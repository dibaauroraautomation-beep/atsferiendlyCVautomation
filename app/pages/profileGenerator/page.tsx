"use client";

/*
  Profile Generator page  (profileGenerator/page.tsx)

  Flow:
    1. The user uploads a CV (PDF only).
    2. The PDF is sent to the n8n workflow  .../webhook/upload-cv-indeed
    3. n8n answers with the extracted info; every value that matches a
       field of the Personal Information form is filled in automatically.
    4. The user can review and edit every field.
    5. "Submit CV" sends every field (section + label + value) as JSON to
       the n8n workflow  .../webhook/submitCV
*/

import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, DragEvent, ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */
const UPLOAD_CV_WEBHOOK = "https://n8naurora.duckdns.org/webhook/upload-cv-indeed";
// const UPLOAD_CV_WEBHOOK = "https://n8naurora.duckdns.org/webhook-test/upload-cv-indeed";
const SUBMIT_CV_WEBHOOK = "https://n8naurora.duckdns.org/webhook/submitCV";
const MAX_FILE_MB = 5;
const REQUEST_TIMEOUT_MS = 120_000;

/* Look & feel */
const BLUE = "#2b5cff"; // form outline colour (same blue as the active sidebar item)
const SIDEBAR_COLOR = "#0a0e2d"; // arrows use the left sidebar colour
const SIDEBAR_DARK = "#04061a"; // darker edge under the arrows (3D look)
const TAB_START = 24; // px: how far from the left edge the first arrow starts

/* ------------------------------------------------------------------ */
/* Form model                                                          */
/* ------------------------------------------------------------------ */
type FormState = {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  linkedin: string;
  portfolio: string;
  jobTitle: string;
  experienceLevel: string;
  cvLanguage: string;
  summary: string;
  skills: string;
  education: string;
  experience: string;
  certifications: string;
  languages: string;
};

const EMPTY_FORM: FormState = {
  fullName: "",
  email: "",
  phone: "",
  location: "",
  linkedin: "",
  portfolio: "",
  jobTitle: "",
  experienceLevel: "",
  cvLanguage: "",
  summary: "",
  skills: "",
  education: "",
  experience: "",
  certifications: "",
  languages: "",
};

/* Words n8n may use for each field (compared in lower case, letters/digits only). */
const ALIASES: Record<keyof FormState, string[]> = {
  fullName: ["fullname", "name", "candidatename", "applicantname"],
  email: ["email", "emailaddress", "mail"],
  phone: ["phone", "phonenumber", "contactnumber", "mobile", "mobilenumber", "telephone", "contact"],
  location: ["location", "address", "city", "cityandcountry", "currentlocation"],
  linkedin: ["linkedin", "linkedinurl", "linkedinprofile"],
  portfolio: ["portfolio", "website", "portfoliourl", "personalwebsite", "github"],
  jobTitle: ["jobtitle", "targetjob", "targetjobtitle", "currenttitle", "currentjobtitle", "headline", "position", "role", "title"],
  experienceLevel: ["experiencelevel", "level", "seniority", "yearsofexperience", "totalexperience"],
  cvLanguage: ["cvlanguage", "preferredcvlanguage", "contactlanguage", "language"],
  summary: ["summary", "profile", "profilesummary", "about", "objective", "professionalsummary"],
  skills: ["skills", "skill", "keyskills", "technicalskills"],
  education: ["education", "educations", "qualification", "qualifications"],
  experience: ["experience", "workexperience", "experiences", "employment", "workhistory"],
  certifications: ["certifications", "certification", "certificate", "certificates"],
  languages: ["languages", "spokenlanguages", "languageproficiency"],
};

/* ------------------------------------------------------------------ */
/* Helpers: turn whatever n8n returns into form values                 */
/* ------------------------------------------------------------------ */
const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Any value -> readable text (arrays become one item per line). */
function toText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) {
    return v
      .map((x) => {
        if (x && typeof x === "object") {
          return Object.values(x as Record<string, unknown>)
            .map(toText)
            .filter(Boolean)
            .join(", ");
        }
        return toText(x);
      })
      .filter(Boolean)
      .join("\n");
  }
  if (typeof v === "object") {
    return Object.values(v as Record<string, unknown>)
      .map(toText)
      .filter(Boolean)
      .join(", ");
  }
  return "";
}

/** Find the object that actually holds the extracted info. */
function unwrap(input: unknown): Record<string, unknown> | null {
  let v: unknown = input;
  for (let i = 0; i < 5; i++) {
    if (typeof v === "string") {
      try {
        v = JSON.parse(v);
      } catch {
        return null;
      }
    }
    if (Array.isArray(v)) {
      if (v.length === 0) return null;
      // [{label, value}, ...] list -> one flat object
      if (v.every((x) => x && typeof x === "object" && "label" in x && "value" in x)) {
        const flat: Record<string, unknown> = {};
        v.forEach((x) => {
          const it = x as { label: unknown; value: unknown };
          flat[String(it.label)] = it.value;
        });
        return flat;
      }
      v = v[0];
      continue;
    }
    if (v && typeof v === "object") {
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj).map(norm);
      const hasKnown = keys.some((k) => Object.values(ALIASES).some((list) => list.includes(k)));
      if (hasKnown) return obj;
      const inner = ["output", "data", "body", "json", "row", "result", "info", "cvinfo", "personalinfo"]
        .map((name) => Object.keys(obj).find((k) => norm(k) === name))
        .find(Boolean);
      if (inner) {
        v = obj[inner];
        continue;
      }
      return obj;
    }
    return null;
  }
  return null;
}

/** Match the response keys with the form fields. Only matched values are returned. */
function mapToForm(raw: unknown): Partial<FormState> {
  const obj = unwrap(raw);
  if (!obj) return {};

  // flatten one level so {personal: {name, email}} also works
  const flat: Record<string, unknown> = {};
  Object.entries(obj).forEach(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      Object.entries(v as Record<string, unknown>).forEach(([k2, v2]) => {
        if (!(k2 in flat)) flat[k2] = v2;
      });
    } else {
      flat[k] = v;
    }
  });

  const out: Partial<FormState> = {};
  (Object.keys(ALIASES) as (keyof FormState)[]).forEach((field) => {
    for (const alias of ALIASES[field]) {
      const key = Object.keys(flat).find((k) => norm(k) === alias);
      if (!key) continue;
      const text = toText(flat[key]);
      if (text) {
        out[field] = text;
        break;
      }
    }
  });
  return out;
}

/** The first bytes of a real PDF are "%PDF". */
async function looksLikePdf(file: File): Promise<boolean> {
  try {
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    return String.fromCharCode(...head).startsWith("%PDF");
  } catch {
    return false;
  }
}

const formatSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/* ------------------------------------------------------------------ */
/* Small UI pieces                                                     */
/* ------------------------------------------------------------------ */
const inputCls =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100";

function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl border border-slate-200 bg-white ${className}`}>{children}</div>;
}

function Input({
  label,
  value,
  onChange,
  filled,
  type = "text",
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  filled: boolean;
  type?: string;
  placeholder?: string;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-600">
        {label}
        {filled && (
          <span className="rounded bg-emerald-50 px-1.5 py-px text-[10px] font-semibold text-emerald-700">Auto-filled</span>
        )}
      </span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        className={inputCls}
      />
    </label>
  );
}

function TextArea({
  label,
  value,
  onChange,
  filled,
  rows = 4,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  filled: boolean;
  rows?: number;
  placeholder?: string;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-600">
        {label}
        {filled && (
          <span className="rounded bg-emerald-50 px-1.5 py-px text-[10px] font-semibold text-emerald-700">Auto-filled</span>
        )}
      </span>
      <textarea
        rows={rows}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputCls} resize-y leading-relaxed`}
      />
    </label>
  );
}

const Spinner = () => (
  <svg className="h-5 w-5 animate-spin text-indigo-600" viewBox="0 0 24 24" fill="none" aria-hidden>
    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
    <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
  </svg>
);

/* ---- form fields (real inputs, filled from the CV) ---- */
const NEON_FIELDS: { id: string; s: string; l: string }[] = [{"id": "s0_0", "s": "s0", "l": "LinkedIn profile URL"}, {"id": "s0_1", "s": "s0", "l": "Online CV / portfolio link"}, {"id": "s0_2", "s": "s0", "l": "Language"}, {"id": "s0_3", "s": "s0", "l": "Auto-fill sections"}, {"id": "s0_4", "s": "s0", "l": "CV title"}, {"id": "s0_5", "s": "s0", "l": "Target role"}, {"id": "s0_17", "s": "s0", "l": "Notes about this CV"}, {"id": "s1_0", "s": "s1", "l": "Full name"}, {"id": "s1_1", "s": "s1", "l": "Headline"}, {"id": "s1_2", "s": "s1", "l": "Date of birth"}, {"id": "s1_3", "s": "s1", "l": "Email"}, {"id": "s1_4", "s": "s1", "l": "Phone"}, {"id": "s1_5", "s": "s1", "l": "Location"}, {"id": "s1_6", "s": "s1", "l": "LinkedIn"}, {"id": "s1_7", "s": "s1", "l": "Portfolio website"}, {"id": "s1_9", "s": "s1", "l": "Professional summary"}, {"id": "s1_10", "s": "s1", "l": "Street address"}, {"id": "s1_11", "s": "s1", "l": "City"}, {"id": "s1_12", "s": "s1", "l": "Postal code"}, {"id": "s1_13", "s": "s1", "l": "Country"}, {"id": "s1_14", "s": "s1", "l": "Preferred contact method"}, {"id": "s1_15", "s": "s1", "l": "Availability"}, {"id": "s1_16", "s": "s1", "l": "Expected salary"}, {"id": "s1_17", "s": "s1", "l": "Middle name"}, {"id": "s1_18", "s": "s1", "l": "Preferred name"}, {"id": "s1_19", "s": "s1", "l": "Gender"}, {"id": "s1_20", "s": "s1", "l": "Nationality"}, {"id": "s1_21", "s": "s1", "l": "Marital status"}, {"id": "s1_22", "s": "s1", "l": "Passport / ID number"}, {"id": "s1_23", "s": "s1", "l": "Work permit status"}, {"id": "s1_24", "s": "s1", "l": "Willing to relocate"}, {"id": "s1_25", "s": "s1", "l": "Willing to travel"}, {"id": "s1_26", "s": "s1", "l": "Notice period"}, {"id": "s1_27", "s": "s1", "l": "Twitter / X"}, {"id": "s1_28", "s": "s1", "l": "Behance"}, {"id": "s1_29", "s": "s1", "l": "Dribbble"}, {"id": "s1_30", "s": "s1", "l": "Medium"}, {"id": "s2_0", "s": "s2", "l": "Institution"}, {"id": "s2_1", "s": "s2", "l": "Degree"}, {"id": "s2_2", "s": "s2", "l": "Field of study"}, {"id": "s2_3", "s": "s2", "l": "Start date"}, {"id": "s2_4", "s": "s2", "l": "End date"}, {"id": "s2_5", "s": "s2", "l": "Grade / CGPA"}, {"id": "s2_6", "s": "s2", "l": "Achievements & activities"}, {"id": "s2_7", "s": "s2", "l": "Award title"}, {"id": "s2_8", "s": "s2", "l": "Awarded by"}, {"id": "s2_9", "s": "s2", "l": "Year"}, {"id": "s2_10", "s": "s2", "l": "Course name"}, {"id": "s2_11", "s": "s2", "l": "Platform"}, {"id": "s2_12", "s": "s2", "l": "Completion date"}, {"id": "s2_13", "s": "s2", "l": "School name"}, {"id": "s2_14", "s": "s2", "l": "Board / curriculum"}, {"id": "s2_15", "s": "s2", "l": "Group / stream"}, {"id": "s2_16", "s": "s2", "l": "Passing year"}, {"id": "s2_17", "s": "s2", "l": "GPA"}, {"id": "s2_18", "s": "s2", "l": "Institution"}, {"id": "s2_19", "s": "s2", "l": "Degree"}, {"id": "s2_20", "s": "s2", "l": "Thesis title"}, {"id": "s2_21", "s": "s2", "l": "Supervisor"}, {"id": "s2_22", "s": "s2", "l": "Clubs & societies"}, {"id": "s2_23", "s": "s2", "l": "Volunteering"}, {"id": "s2_24", "s": "s2", "l": "Other academic notes"}, {"id": "s3_0", "s": "s3", "l": "Project title"}, {"id": "s3_1", "s": "s3", "l": "Your role"}, {"id": "s3_2", "s": "s3", "l": "Project link"}, {"id": "s3_3", "s": "s3", "l": "Start date"}, {"id": "s3_4", "s": "s3", "l": "End date"}, {"id": "s3_5", "s": "s3", "l": "Technologies used"}, {"id": "s3_6", "s": "s3", "l": "What did you build?"}, {"id": "s3_7", "s": "s3", "l": "Team size"}, {"id": "s3_8", "s": "s3", "l": "Key result"}, {"id": "s3_9", "s": "s3", "l": "Client / company"}, {"id": "s3_10", "s": "s3", "l": "Live demo link"}, {"id": "s3_11", "s": "s3", "l": "Screenshot URL"}, {"id": "s3_12", "s": "s3", "l": "Project category"}, {"id": "s3_13", "s": "s3", "l": "Project status"}, {"id": "s3_14", "s": "s3", "l": "Client"}, {"id": "s3_15", "s": "s3", "l": "Budget"}, {"id": "s3_16", "s": "s3", "l": "Duration"}, {"id": "s3_17", "s": "s3", "l": "Responsibilities"}, {"id": "s3_18", "s": "s3", "l": "Methodology"}, {"id": "s3_19", "s": "s3", "l": "Version control"}, {"id": "s3_20", "s": "s3", "l": "Hosting platform"}, {"id": "s3_21", "s": "s3", "l": "Users reached"}, {"id": "s3_22", "s": "s3", "l": "Revenue impact"}, {"id": "s3_23", "s": "s3", "l": "Awards or recognition"}, {"id": "s3_24", "s": "s3", "l": "Lessons learned"}, {"id": "s4_0", "s": "s4", "l": "Job title"}, {"id": "s4_1", "s": "s4", "l": "Company"}, {"id": "s4_2", "s": "s4", "l": "Location"}, {"id": "s4_3", "s": "s4", "l": "Start date"}, {"id": "s4_4", "s": "s4", "l": "End date"}, {"id": "s4_5", "s": "s4", "l": "Employment type"}, {"id": "s4_6", "s": "s4", "l": "Key achievements"}, {"id": "s4_7", "s": "s4", "l": "Tools used"}, {"id": "s4_8", "s": "s4", "l": "Team size"}, {"id": "s4_9", "s": "s4", "l": "Reported to"}, {"id": "s4_10", "s": "s4", "l": "Referee name"}, {"id": "s4_11", "s": "s4", "l": "Referee email"}, {"id": "s4_12", "s": "s4", "l": "Referee phone"}, {"id": "s4_13", "s": "s4", "l": "Company website"}, {"id": "s4_14", "s": "s4", "l": "Industry"}, {"id": "s4_15", "s": "s4", "l": "Company size"}, {"id": "s4_16", "s": "s4", "l": "Department"}, {"id": "s4_17", "s": "s4", "l": "Starting salary"}, {"id": "s4_18", "s": "s4", "l": "Final salary"}, {"id": "s4_19", "s": "s4", "l": "Bonuses"}, {"id": "s4_20", "s": "s4", "l": "Reason for leaving"}, {"id": "s4_21", "s": "s4", "l": "Employment status"}, {"id": "s4_22", "s": "s4", "l": "Direct reports"}, {"id": "s4_23", "s": "s4", "l": "Budget owned"}, {"id": "s4_24", "s": "s4", "l": "Key tools"}, {"id": "s4_25", "s": "s4", "l": "Major accomplishments"}, {"id": "s5_0", "s": "s5", "l": "Certification name"}, {"id": "s5_1", "s": "s5", "l": "Issuing organisation"}, {"id": "s5_2", "s": "s5", "l": "Credential ID"}, {"id": "s5_3", "s": "s5", "l": "Issue date"}, {"id": "s5_4", "s": "s5", "l": "Expiry date"}, {"id": "s5_5", "s": "s5", "l": "Credential URL"}, {"id": "s5_6", "s": "s5", "l": "Topics covered"}, {"id": "s5_7", "s": "s5", "l": "Score / grade"}, {"id": "s5_8", "s": "s5", "l": "Additional notes"}, {"id": "s5_9", "s": "s5", "l": "Issuer website"}, {"id": "s5_10", "s": "s5", "l": "Issuer country"}, {"id": "s5_11", "s": "s5", "l": "Certificate level"}, {"id": "s5_12", "s": "s5", "l": "Exam code"}, {"id": "s5_13", "s": "s5", "l": "Training provider"}, {"id": "s5_14", "s": "s5", "l": "Study hours"}, {"id": "s5_15", "s": "s5", "l": "Exam date"}, {"id": "s5_16", "s": "s5", "l": "Retake count"}, {"id": "s5_17", "s": "s5", "l": "Renewal required"}, {"id": "s5_18", "s": "s5", "l": "Renewal date"}, {"id": "s5_19", "s": "s5", "l": "Continuing education credits"}, {"id": "s5_20", "s": "s5", "l": "Certificate status"}, {"id": "s6_0", "s": "s6", "l": "Skill"}, {"id": "s6_1", "s": "s6", "l": "Proficiency"}, {"id": "s6_2", "s": "s6", "l": "Years of experience"}, {"id": "s6_3", "s": "s6", "l": "Skill"}, {"id": "s6_4", "s": "s6", "l": "Proficiency"}, {"id": "s6_5", "s": "s6", "l": "Language"}, {"id": "s6_6", "s": "s6", "l": "Level"}, {"id": "s6_10", "s": "s6", "l": "Describe your top strengths"}, {"id": "s7_0", "s": "s7", "l": "Hiring manager name"}, {"id": "s7_1", "s": "s7", "l": "Company name"}, {"id": "s7_2", "s": "s7", "l": "Job title applying for"}, {"id": "s7_3", "s": "s7", "l": "Subject line"}, {"id": "s7_4", "s": "s7", "l": "Letter body"}, {"id": "s7_5", "s": "s7", "l": "Writing tone"}, {"id": "s7_6", "s": "s7", "l": "Length"}, {"id": "s7_7", "s": "s7", "l": "Greeting"}, {"id": "s7_8", "s": "s7", "l": "Opening hook"}, {"id": "s7_9", "s": "s7", "l": "Closing line"}, {"id": "s7_10", "s": "s7", "l": "Signature name"}, {"id": "s7_11", "s": "s7", "l": "Contact line"}, {"id": "s7_12", "s": "s7", "l": "Your full name"}, {"id": "s7_13", "s": "s7", "l": "Your address"}, {"id": "s7_14", "s": "s7", "l": "Your email"}, {"id": "s7_15", "s": "s7", "l": "Your phone"}, {"id": "s7_16", "s": "s7", "l": "Date"}, {"id": "s7_17", "s": "s7", "l": "Company address"}, {"id": "s7_18", "s": "s7", "l": "Hiring manager title"}, {"id": "s7_19", "s": "s7", "l": "Job reference number"}, {"id": "s7_20", "s": "s7", "l": "Where you found the role"}, {"id": "s7_21", "s": "s7", "l": "Key achievement 1"}, {"id": "s7_22", "s": "s7", "l": "Key achievement 2"}, {"id": "s7_23", "s": "s7", "l": "Why this company"}, {"id": "s8_0", "s": "s8", "l": "Template style"}, {"id": "s8_1", "s": "s8", "l": "Accent colour"}, {"id": "s8_2", "s": "s8", "l": "File format"}, {"id": "s8_3", "s": "s8", "l": "File name"}, {"id": "s8_4", "s": "s8", "l": "Education"}, {"id": "s8_5", "s": "s8", "l": "Projects"}, {"id": "s8_6", "s": "s8", "l": "Certifications"}, {"id": "s8_7", "s": "s8", "l": "Cover letter"}, {"id": "s8_8", "s": "s8", "l": "Public link"}, {"id": "s8_9", "s": "s8", "l": "Password protection"}, {"id": "s8_10", "s": "s8", "l": "Page size"}, {"id": "s8_11", "s": "s8", "l": "Margins"}, {"id": "s8_12", "s": "s8", "l": "Font family"}, {"id": "s8_13", "s": "s8", "l": "Font size"}, {"id": "s8_14", "s": "s8", "l": "Line spacing"}, {"id": "s8_15", "s": "s8", "l": "Primary colour"}, {"id": "s8_16", "s": "s8", "l": "Heading style"}, {"id": "s8_17", "s": "s8", "l": "Photo"}, {"id": "s8_18", "s": "s8", "l": "Icons"}, {"id": "s8_19", "s": "s8", "l": "Spelling check"}, {"id": "s8_20", "s": "s8", "l": "Missing sections"}, {"id": "s8_21", "s": "s8", "l": "ATS compatibility"}, {"id": "s8_22", "s": "s8", "l": "Page count"}, {"id": "s8_23", "s": "s8", "l": "Last saved"}];

type NeonCtxType = {
  values: Record<string, string>;
  filled: Record<string, boolean>;
  setValue: (id: string, v: string) => void;
};
const NeonCtx = createContext<NeonCtxType>({ values: {}, filled: {}, setValue: () => {} });

function Fld({ id, label, ph, h }: { id: string; label: string; c?: string; ph: string; h?: number }) {
  const { values, filled, setValue } = useContext(NeonCtx);
  const common = {
    id: "f_" + id,
    className: "fi",
    value: values[id] ?? "",
    placeholder: ph,
    autoComplete: "off",
  };
  return (
    <div>
      <label className="fl" htmlFor={"f_" + id}>
        {label}
        {filled[id] && values[id] ? <span className="af">Auto-filled</span> : null}
      </label>
      {h ? (
        <textarea
          {...common}
          onChange={(e) => setValue(id, e.target.value)}
          style={{ height: h + "px", paddingTop: "14px", resize: "none" } as CSSProperties}
        />
      ) : (
        <input {...common} onChange={(e) => setValue(id, e.target.value)} />
      )}
    </div>
  );
}

/* section names, in the same order as the ids s0 ... s8 */
const SECTION_NAMES = [
  "Upload CV",
  "Profile Information",
  "Education",
  "Projects",
  "Work Experience",
  "Certifications",
  "Skills",
  "Cover Letter",
  "CV Preview",
];

/** Every field of the form, with its section + label, ready to send to n8n. */
function buildSubmitPayload(values: Record<string, string>, email: string, userId: string, cvFileName: string) {
  const fields: { id: string; section: string; label: string; value: string }[] = [];
  const data: Record<string, Record<string, string>> = {};
  const seen: Record<string, number> = {};

  NEON_FIELDS.forEach((f) => {
    const section = SECTION_NAMES[Number(f.s.slice(1))] ?? f.s;
    const value = (values[f.id] ?? "").trim();
    fields.push({ id: f.id, section, label: f.l, value });

    // some labels repeat inside one section (e.g. two "Skill" fields): number the repeats
    const k = section + "|" + f.l;
    seen[k] = (seen[k] ?? 0) + 1;
    const key = seen[k] === 1 ? f.l : `${f.l} (${seen[k]})`;
    (data[section] ??= {})[key] = value;
  });

  return {
    submittedAt: new Date().toISOString(),
    email,
    "user id": userId,
    cvFileName,
    fields, // flat list: [{ id, section, label, value }]
    data, // grouped: { "Profile Information": { "Full name": "..." } }
  };
}

/* where each of the old 15 form values goes in the neon form */
const NEON_EXPLICIT: Record<keyof FormState, [string, string][]> = {
  fullName: [["s1", "Full name"]],
  email: [["s1", "Email"]],
  phone: [["s1", "Phone"]],
  location: [["s1", "Location"]],
  linkedin: [["s1", "LinkedIn"], ["s0", "LinkedIn profile URL"]],
  portfolio: [["s1", "Portfolio website"], ["s0", "Online CV / portfolio link"]],
  jobTitle: [["s1", "Headline"], ["s0", "Target role"]],
  experienceLevel: [["s1", "Availability"]],
  cvLanguage: [["s0", "Language"]],
  summary: [["s1", "Professional summary"]],
  skills: [["s6", "Describe your top strengths"]],
  education: [["s2", "Achievements & activities"]],
  experience: [["s4", "Key achievements"]],
  certifications: [["s5", "Additional notes"]],
  languages: [["s6", "Language"]],
};

/* other words n8n may use for a neon field label (letters/digits only) */
const NEON_LABEL_ALIASES: Record<string, string[]> = {
  institution: ["school", "university", "college", "institute"],
  degree: ["qualification", "degreename"],
  fieldofstudy: ["field", "major", "subject", "fieldofstudy"],
  startdate: ["start", "from", "startyear"],
  enddate: ["end", "to", "endyear", "graduationdate"],
  gradecgpa: ["gpa", "cgpa", "grade"],
  jobtitle: ["title", "position", "role"],
  company: ["employer", "organization", "organisation", "companyname"],
  keyachievements: ["description", "responsibilities", "achievements", "highlights"],
  projecttitle: ["name", "title", "project"],
  whatdidyoubuild: ["description", "summary"],
  technologiesused: ["technologies", "stack", "techstack", "tools"],
  projectlink: ["url", "link"],
  certificationname: ["name", "certification", "title", "certificate"],
  issuingorganisation: ["issuer", "issuedby", "organization", "organisation", "authority"],
  issuedate: ["date", "issued", "year"],
  skill: ["name", "skill"],
  language: ["name", "language"],
  proficiency: ["level"],
  headline: ["jobtitle", "title"],
  dateofbirth: ["dob", "birthdate"],
  streetaddress: ["address"],
  postalcode: ["zip", "zipcode", "postcode"],
  github: ["githuburl"],
  nationality: ["citizenship"],
  gender: ["sex"],
};

const NEON_SECTION_HINT: Record<string, string> = {
  education: "s2", educations: "s2", academic: "s2",
  projects: "s3", project: "s3",
  experience: "s4", experiences: "s4", workexperience: "s4", employment: "s4", workhistory: "s4",
  certifications: "s5", certification: "s5", certificates: "s5", certificate: "s5",
  skills: "s6", skill: "s6", languages: "s6",
  coverletter: "s7",
};

/* ---- n8n answers with rows of the CV table (one flat object per upload) ---- */
const rowText = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
  const x = s.trim();
  return x.toLowerCase() === "null" || x.toLowerCase() === "undefined" ? "" : x;
};

const parseMaybeJson = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

/** One row or several rows can come back: take the row of the file that was just uploaded (newest one). */
function pickRow(raw: unknown, fileName: string): Record<string, unknown> | null {
  const v: unknown = parseMaybeJson(raw);
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    return "personalinfo" in o || "cvfilename" in o ? o : null;
  }
  if (!Array.isArray(v)) return null;
  const rows = v.filter(
    (x): x is Record<string, unknown> => !!x && typeof x === "object" && ("personalinfo" in x || "cvfilename" in x),
  );
  if (rows.length === 0) return null;
  const same = rows.filter((r) => norm(rowText(r.cvfilename)) === norm(fileName));
  const pool = same.length ? same : rows;
  const stamp = (r: Record<string, unknown>) =>
    Date.parse(rowText(r.createdAt) || rowText(r.uploaddate)) || Number(r.id) || 0;
  return pool.reduce((best, r) => (stamp(r) >= stamp(best) ? r : best));
}

const TECH_WORDS = [
  "Python", "PyTorch", "TensorFlow", "scikit-learn", "Docker", "Kubernetes", "Airflow", "Prefect", "GitHub Actions",
  "Jenkins", "Terraform", "AWS", "S3", "ECS", "Azure", "GCP", "Prometheus", "Grafana", "SQL", "PostgreSQL", "MLflow",
  "Kafka", "Spark", "React", "Node.js", "JavaScript", "TypeScript", "Java", "Go", "Git", "FastAPI", "REST",
];
const findTech = (text: string) =>
  TECH_WORDS.filter((w) =>
    new RegExp("(^|[^A-Za-z0-9])" + w.replace(/[.+]/g, "\\$&") + "([^A-Za-z0-9]|$)").test(text),
  ).join(", ");

/** Jobs written as:  Title — Company Jan 2023 – Present | Location   (description lines follow) */
function parseDashJobs(text: string) {
  const re =
    /(?:^|\n|\.\s)([^\n.|—]+?)\s+—\s+([^\n|]*?)\s+((?:[A-Z][a-z]{2}\s+)?\d{4})\s*[–-]\s*((?:[A-Z][a-z]{2}\s+)?\d{4}|Present)\s*\|\s*([^\n]*)/g;
  const hits: { title: string; company: string; start: string; end: string; loc: string; from: number; to: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    hits.push({
      title: m[1].trim(),
      company: m[2].trim(),
      start: m[3],
      end: m[4],
      loc: m[5].trim(),
      from: m.index + m[0].indexOf(m[1]),
      to: m.index + m[0].length,
    });
  }
  return hits.map((h, i) => ({
    ...h,
    desc: text.slice(h.to, i + 1 < hits.length ? hits[i + 1].from : text.length).trim(),
  }));
}

/** One CV row (personalinfo, education, experience, skill, ...) -> neon field values. */
function mapRowToNeon(row: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (s: string, l: string, v: string) => {
    if (!v) return;
    const f = NEON_FIELDS.find((x) => x.s === s && x.l === l && !(x.id in out));
    if (f) out[f.id] = v;
  };

  // personalinfo = '[{"label":"Name","value":"..."}, ...]'
  const info: Record<string, string> = {};
  const pi = parseMaybeJson(row.personalinfo);
  if (Array.isArray(pi)) {
    pi.forEach((x) => {
      const it = x as { label?: unknown; value?: unknown };
      const k = rowText(it?.label).toLowerCase();
      if (k) info[k] = rowText(it?.value);
    });
  }

  const name = info["name"] || rowText(row.name);
  const email = info["email"] || rowText(row.email);
  const phone = info["contact number"] || info["phone"] || "";
  const address = info["address"] || rowText(row.location);
  const linkedin = info["linkedin"] || "";
  const cvLang = info["preferred cv language"] || rowText(row.cvLanguage);
  const level = info["experience level"] || rowText(row.experiencelevel);
  const targets = rowText(row.Targetjob).split(",").map((x) => x.trim()).filter(Boolean);

  put("s1", "Full name", name);
  put("s1", "Email", email);
  put("s1", "Phone", phone);
  put("s1", "Location", address);
  put("s1", "LinkedIn", linkedin);
  put("s1", "Headline", targets[0] ?? "");
  const addrParts = address.split(",").map((x) => x.trim()).filter(Boolean);
  if (addrParts.length >= 2) {
    put("s1", "City", addrParts[0]);
    put("s1", "Country", addrParts[addrParts.length - 1]);
  }
  const baseName = rowText(row.cvfilename).replace(/\.pdf$/i, "");
  put("s0", "LinkedIn profile URL", linkedin);
  put("s0", "Language", cvLang);
  put("s0", "CV title", baseName);
  put("s0", "Target role", targets.join(", "));
  put("s0", "Notes about this CV", level ? "Experience level: " + level : "");
  put("s7", "Your full name", name);
  put("s7", "Signature name", name);
  put("s7", "Your email", email);
  put("s7", "Your phone", phone);
  put("s7", "Your address", address);
  put("s8", "File name", baseName);

  // education: one line per entry:  Degree | Institution | 2018 [| 2021]
  type Cert = { name: string; org: string; date: string };
  const certList: Cert[] = rowText(row.certificate)
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((n) => ({ name: n, org: "", date: "" }));
  rowText(row.education)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .forEach((line) => {
      const parts = line.split("|").map((x) => x.trim());
      const years = parts.slice(2).filter((x) => /^\d{4}$/.test(x));
      if (/certif/i.test(parts[0])) {
        certList.push({ name: parts[0], org: parts[1] ?? "", date: years[0] ?? "" });
        return;
      }
      let degree = parts[0];
      let field = "";
      const mIn = degree.match(/^(.+?)\s+in\s+(.+)$/i);
      const mComma = degree.match(/^(.+),\s*([^,]+)$/);
      if (mIn) {
        degree = mIn[1];
        field = mIn[2];
      } else if (mComma) {
        degree = mComma[1];
        field = mComma[2];
      }
      put("s2", "Degree", degree);
      put("s2", "Field of study", field);
      put("s2", "Institution", parts[1] ?? "");
      if (years.length >= 2) {
        put("s2", "Start date", years[0]);
        put("s2", "End date", years[1]);
      } else if (years.length === 1) {
        put("s2", "End date", years[0]);
      }
    });

  // experience (the projects part can be glued to the end of it)
  let exp = rowText(row.experience);
  let projText = rowText(row.project);
  const pIdx = exp.search(/\bPROJECTS\b/);
  if (pIdx >= 0) {
    if (!projText) projText = exp.slice(pIdx).replace(/^PROJECTS\s*(\([^)]*\))?\s*/, "").trim();
    exp = exp.slice(0, pIdx).trim();
  }
  let achText = "";
  if (exp) {
    const lines = exp.split("\n").map((l) => l.trim()).filter(Boolean);
    const m = lines[0]?.match(/^(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s+—\s+(.+)$/);
    const jobs = m ? [] : parseDashJobs(exp);
    if (m) {
      // Title | Company, City | Jan 2022 – Present — description
      const comp = m[2].split(",").map((x) => x.trim());
      const dates = m[3].split(/\s+[–-]\s+/);
      put("s4", "Job title", m[1]);
      put("s4", "Company", comp.length > 1 ? comp.slice(0, -1).join(", ") : comp[0]);
      put("s4", "Location", comp.length > 1 ? comp[comp.length - 1] : "");
      put("s4", "Start date", dates[0] ?? "");
      put("s4", "End date", dates[1] ?? "");
      put("s4", "Key achievements", m[4]);
      achText = m[4];
      put("s4", "Tools used", findTech(m[4]));
      put("s4", "Major accomplishments", lines.slice(1).join("\n"));
    } else if (jobs.length) {
      // Title — Company Jan 2023 – Present | Location
      const j = jobs[0];
      put("s4", "Job title", j.title);
      put("s4", "Company", j.company);
      put("s4", "Location", j.loc);
      put("s4", "Start date", j.start);
      put("s4", "End date", j.end);
      put("s4", "Key achievements", j.desc);
      achText = j.desc;
      put("s4", "Tools used", findTech(j.desc));
      put(
        "s4",
        "Major accomplishments",
        jobs
          .slice(1)
          .map((x) => `${x.title} - ${x.company} (${x.start} - ${x.end}): ${x.desc}`)
          .join("\n\n"),
      );
    } else {
      put("s4", "Key achievements", exp);
      achText = exp;
    }
  }

  // project:  Title — Role (first line), then the description
  if (projText) {
    const pl = projText.split("\n").map((l) => l.trim()).filter(Boolean);
    const pm = pl[0]?.match(/^(.+?)\s+—\s+(.+)$/);
    put("s3", "Project title", pm ? pm[1] : "");
    put("s3", "Your role", pm ? pm[2] : "");
    put("s3", "What did you build?", (pm ? pl.slice(1) : pl).join("\n"));
    put("s3", "Technologies used", findTech(projText));
  }

  // skills
  const skills = rowText(row.skill).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  put("s6", "Skill", skills[0] ?? "");
  put("s6", "Skill", skills[1] ?? "");
  put("s6", "Describe your top strengths", skills.join(", "));

  // certificates (first one fills the fields, the others go to the notes)
  if (certList.length) {
    put("s5", "Certification name", certList[0].name);
    put("s5", "Issuing organisation", certList[0].org);
    put("s5", "Issue date", certList[0].date);
    put(
      "s5",
      "Additional notes",
      certList
        .slice(1)
        .map((c) => [c.name, [c.org, c.date].filter(Boolean).join(", ")].filter(Boolean).join(" - "))
        .join("\n"),
    );
  }

  // languages, interests
  put("s6", "Language", rowText(row.language).split(/\n|\|/).map((x) => x.trim()).filter(Boolean).join(", "));
  put("s2", "Clubs & societies", rowText(row.cocurriculum));
  put("s2", "Other academic notes", rowText(row.interest));

  // saved cover letter ('coverLatter' = JSON with letter, subject, targetRole, ...): every key goes to its field
  const CL_KEYS: Record<string, string> = {
    letter: "Letter body", letterbody: "Letter body", body: "Letter body", coverletter: "Letter body",
    subject: "Subject line", subjectline: "Subject line",
    targetrole: "Job title applying for", jobtitle: "Job title applying for", role: "Job title applying for",
    hiringmanager: "Hiring manager name", hiringmanagername: "Hiring manager name", recipient: "Hiring manager name",
    hiringmanagertitle: "Hiring manager title",
    company: "Company name", companyname: "Company name", employer: "Company name",
    companyaddress: "Company address",
    jobreference: "Job reference number", jobreferencenumber: "Job reference number", referencenumber: "Job reference number",
    wherefound: "Where you found the role", whereyoufoundtherole: "Where you found the role", source: "Where you found the role",
    whythiscompany: "Why this company", whycompany: "Why this company",
    tone: "Writing tone", writingtone: "Writing tone", length: "Length", greeting: "Greeting",
    openinghook: "Opening hook", closingline: "Closing line", closing: "Closing line",
  };
  const cl = parseMaybeJson(row.coverLatter);
  if (cl && typeof cl === "object" && !Array.isArray(cl)) {
    Object.entries(cl as Record<string, unknown>).forEach(([k, v]) => {
      const label = CL_KEYS[norm(k)] ?? NEON_FIELDS.find((f) => f.s === "s7" && norm(f.l) === norm(k))?.l;
      if (label) put("s7", label, rowText(v));
    });
  } else if (typeof cl === "string" && cl.trim() && rowText(row.coverLatter)) {
    put("s7", "Letter body", rowText(row.coverLatter)); // plain text letter
  }

  // the rest of the Cover Letter step, built from the CV itself
  const role = targets[0] ?? "";
  put("s7", "Job title applying for", role);
  put("s7", "Subject line", role ? "Application for " + role : "");
  put("s7", "Greeting", "Dear Hiring Team,");
  put("s7", "Contact line", [email, phone].filter(Boolean).join(" | "));
  put("s7", "Date", new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }));
  const ach = achText
    .split(/\n|(?<=[.!?])\s+(?=[A-Z])/)
    .map((x) => x.trim())
    .filter((x) => x.length > 20);
  put("s7", "Key achievement 1", ach[0] ?? "");
  put("s7", "Key achievement 2", ach[1] ?? "");
  return out;
}

/** n8n response -> { fieldId: value } for the neon form. */
function mapToNeon(raw: unknown, userEmail: string, fileName = ""): Record<string, string> {
  const row = pickRow(raw, fileName);
  if (row) {
    const mapped = mapRowToNeon(row);
    if (Object.keys(mapped).length) {
      const emailField = NEON_FIELDS.find((f) => f.s === "s1" && f.l === "Email");
      if (emailField && !mapped[emailField.id] && userEmail) mapped[emailField.id] = userEmail;
      return mapped;
    }
  }
  const out: Record<string, string> = {};
  const byLabel = (s: string, l: string) => NEON_FIELDS.find((f) => f.s === s && f.l === l && !(f.id in out));

  // 1) the 15 known values
  const known = mapToForm(raw);
  (Object.keys(known) as (keyof FormState)[]).forEach((k) => {
    const v = known[k];
    if (!v) return;
    NEON_EXPLICIT[k].forEach(([s, l]) => {
      const f = byLabel(s, l);
      if (f) out[f.id] = v;
    });
  });

  // 2) every other key whose name matches a neon label
  const obj = unwrap(raw);
  if (obj) {
    const items: { key: string; value: string; hint: string }[] = [];
    const walk = (o: Record<string, unknown>, hint: string, depth: number) => {
      for (const [k, v] of Object.entries(o)) {
        const h = NEON_SECTION_HINT[norm(k)] ?? hint;
        if (Array.isArray(v)) {
          const first = v.find((x) => x && typeof x === "object" && !Array.isArray(x));
          if (first && depth < 4) walk(first as Record<string, unknown>, h, depth + 1);
        } else if (v && typeof v === "object") {
          if (depth < 4) walk(v as Record<string, unknown>, h, depth + 1);
        } else {
          const text = toText(v);
          if (text) items.push({ key: norm(k), value: text, hint: h });
        }
      }
    };
    walk(obj, "", 0);

    items.forEach(({ key, value, hint }) => {
      const sections = hint ? [hint] : ["s1", "s0"];
      const f = NEON_FIELDS.find(
        (x) =>
          sections.includes(x.s) &&
          !(x.id in out) &&
          (norm(x.l) === key || (NEON_LABEL_ALIASES[norm(x.l)] ?? []).includes(key)),
      );
      if (f) out[f.id] = value;
    });
  }

  if (userEmail && !Object.keys(out).some((id) => NEON_FIELDS.find((f) => f.id === id)?.l === "Email")) {
    const f = byLabel("s1", "Email");
    if (f) out[f.id] = userEmail;
  }
  return out;
}

/* ---------------- Neon timeline form ---------------- */
const NEON_CSS = `
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
.fl{display:block;font-size:12px;font-weight:700;color:#0b1024;margin:0 0 7px 4px}
.fi{height:46px;border-radius:12px;border:1.5px solid ${BLUE};background:#fff;box-shadow:none;display:flex;align-items:center;padding:0 16px;font-size:13px;color:#6b7390;box-sizing:border-box}
.sh{display:flex;align-items:center;gap:16px;margin:0 0 16px;font-size:15px;font-weight:800;color:#0b1024;letter-spacing:.2px}
.sh i{flex:1;height:1.5px;border-radius:2px;background:linear-gradient(90deg,${BLUE},#ffffff00)}
.sg{display:grid;grid-template-columns:1fr;gap:16px 0;margin-bottom:30px}
.fb{height:48px;border-radius:14px;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:800;color:#0b1024;box-sizing:border-box}

input.fi,textarea.fi{width:100%;outline:none;font-family:inherit;color:#0b1024}
input.fi::placeholder,textarea.fi::placeholder{color:#6b7390}
input.fi:focus,textarea.fi:focus{box-shadow:0 0 0 3px rgba(43,92,255,.15)}
.af{margin-left:8px;padding:1px 6px;border-radius:6px;background:#dcfce7;color:#047857;font-size:10px;font-weight:700}
.tb{transition:transform .12s}
#tabbar::-webkit-scrollbar{display:none}
.tb.on,.tb:active{transform:translateY(6px)!important;filter:drop-shadow(0 1px 0 #1a3fb8) drop-shadow(0 3px 3px rgba(0,0,0,.35)) drop-shadow(0 0 10px ${BLUE})!important}
.tb.on>div,.tb:active>div{background:linear-gradient(180deg,#7d9bff 0,${BLUE} 38%,#1a3fb8 100%)!important;box-shadow:inset 0 8px 12px rgba(0,0,0,.3),inset 0 -3px 6px rgba(255,255,255,.2)!important}
html{scroll-behavior:smooth}
body{background:#fff}`;

/* the 9 arrows in the top bar (all use the sidebar colour) */
const TAB_ICON_PROPS = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "#ffffff",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};
const TABS: { href: string; label: string; icon: ReactNode }[] = [
  { href: "#s0", label: "Upload CV", icon: <svg {...TAB_ICON_PROPS}><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></svg> },
  { href: "#s1", label: "Profile Information", icon: <svg {...TAB_ICON_PROPS}><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-7 8-7s8 3 8 7" /></svg> },
  { href: "#s2", label: "Education", icon: <svg {...TAB_ICON_PROPS}><path d="M2 9l10-5 10 5-10 5z" /><path d="M6 11v5c3 2 9 2 12 0v-5" /></svg> },
  { href: "#s3", label: "Projects", icon: <svg {...TAB_ICON_PROPS}><path d="M3 6h7l2 2h9v11H3z" /></svg> },
  { href: "#s4", label: "Work Experience", icon: <svg {...TAB_ICON_PROPS}><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V4h6v3M3 13h18" /></svg> },
  { href: "#s5", label: "Certifications", icon: <svg {...TAB_ICON_PROPS}><circle cx="12" cy="9" r="6" /><path d="M8.5 14L7 22l5-3 5 3-1.5-8" /></svg> },
  { href: "#s6", label: "Skills", icon: <svg {...TAB_ICON_PROPS}><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" /></svg> },
  { href: "#s7", label: "Cover Letter", icon: <svg {...TAB_ICON_PROPS}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg> },
  { href: "#s8", label: "CV Preview", icon: <svg {...TAB_ICON_PROPS}><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg> },
];
const TAB_W = 164;
const TAB_STEP = 154;
const TAB_END_PAD = 620; // free space after the last arrow so it can scroll to the centre
const TAB_ROW_W = TAB_START + (TABS.length - 1) * TAB_STEP + TAB_W + TAB_END_PAD;

type NeonUpload = {
  uploading: boolean;
  dragActive: boolean;
  error: string;
  fileName: string;
  filledCount: number;
  onPick: () => void;
  onDragOver: (e: DragEvent<HTMLDivElement>) => void;
  onDragLeave: (e: DragEvent<HTMLDivElement>) => void;
  onDrop: (e: DragEvent<HTMLDivElement>) => void;
};

type NeonSubmit = {
  submitting: boolean;
  status: "idle" | "success" | "error";
  message: string;
  onSubmit: () => void;
};

function NeonTimelineForm({ upload, submit, ctx }: { upload: NeonUpload; submit: NeonSubmit; ctx: NeonCtxType }) {
  useEffect(() => {
    let last = -1;

    const ctr = (i: number) => {
      const bar = document.getElementById("tabbar");
      const el = document.querySelectorAll<HTMLElement>(".tb")[i];
      if (bar && el) bar.scrollTo({ left: el.offsetLeft + 82 - bar.clientWidth / 2, behavior: "smooth" });
    };

    const upd = () => {
      let k = 0;
      for (let i = 0; i < 9; i++) {
        const e = document.getElementById("s" + i);
        if (e && e.getBoundingClientRect().top <= 240) k = i;
      }
      document.querySelectorAll(".tb").forEach((t, idx) => t.classList.toggle("on", idx === k));
      if (k !== last) {
        last = k;
        ctr(k);
      }
    };

    const tabs = Array.from(document.querySelectorAll<HTMLElement>(".tb"));
    const clickHandlers = tabs.map((_, i) => () => ctr(i));
    tabs.forEach((el, i) => el.addEventListener("click", clickHandlers[i]));
    document.addEventListener("scroll", upd, true);
    window.addEventListener("resize", upd);
    upd();

    return () => {
      tabs.forEach((el, i) => el.removeEventListener("click", clickHandlers[i]));
      document.removeEventListener("scroll", upd, true);
      window.removeEventListener("resize", upd);
    };
  }, []);

  return (
    <NeonCtx.Provider value={ctx}>
      <style>{NEON_CSS}</style>
<div id="s-top" style={{ width: "100%", minHeight: "100vh", background: "#ffffff", padding: "0 0 90px", boxSizing: "border-box" }}>
<a id="uptop" href="#s-top" aria-label="Back to top" style={{ position: "fixed", right: "28px", bottom: "28px", zIndex: "50", width: "56px", height: "56px", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", textDecoration: "none", cursor: "pointer", background: "#ffffff", border: "2px solid " + BLUE, boxSizing: "border-box" }}><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg></a>
<div id="tabbar" style={{ position: "sticky", top: "0", zIndex: "40", background: "#ffffff", height: "190px", overflowX: "auto", overflowY: "hidden", scrollbarWidth: "none" }}>
<div style={{ position: "relative", width: TAB_ROW_W + "px", height: "190px" }}>
{TABS.map((t, i) => (
  <a
    key={t.href}
    href={t.href}
    className="tb"
    style={{ display: "block", textDecoration: "none", cursor: "pointer", position: "absolute", left: TAB_START + i * TAB_STEP + "px", top: "62px", width: TAB_W + "px", height: "76px", filter: `drop-shadow(0 7px 0 ${SIDEBAR_DARK}) drop-shadow(0 14px 9px rgba(0,0,0,.3))` }}
  >
    <div style={{ width: TAB_W + "px", height: "76px", background: `linear-gradient(180deg,#1c2256 0,${SIDEBAR_COLOR} 38%,#080c26 100%)`, clipPath: "polygon(0 0,88% 0,100% 50%,88% 100%,0 100%,12% 50%)", display: "flex", alignItems: "center", justifyContent: "center", gap: "4px", padding: "0 20px 0 26px", boxSizing: "border-box" }}>
      <div style={{ flex: "none" }}>{t.icon}</div>
      <div style={{ fontSize: "12.5px", fontWeight: "700", lineHeight: "1.15", color: "#ffffff", textAlign: "left" }}>{t.label}</div>
    </div>
  </a>
))}
</div></div>
<div style={{ width: "640px", margin: "28px auto 0", boxSizing: "border-box", padding: "34px 36px", borderRadius: "24px", background: "#ffffff", border: "1.5px solid " + BLUE }}>
<div style={{ fontSize: "24px", fontWeight: "800", color: "#0b1024", marginLeft: "4px" }}>Build your CV</div>
<div style={{ fontSize: "13px", color: "#6b7390", margin: "4px 0 26px 4px" }}>Complete every section below · 9 steps in one form</div>
<div id="s0" style={{ scrollMarginTop: "210px", marginTop: "0px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>Upload CV</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 1 of 9 · Start with your existing CV</div></div></div><div className="sh" style={{ "--c": "#22b8ff" } as CSSProperties}>Upload file<i></i></div>
<div className="sg">
<div
  onClick={() => !upload.uploading && upload.onPick()}
  onDragOver={upload.onDragOver}
  onDragEnter={upload.onDragOver}
  onDragLeave={upload.onDragLeave}
  onDrop={upload.onDrop}
  role="button"
  tabIndex={0}
  onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !upload.uploading) upload.onPick(); }}
  style={{ height: "190px", borderRadius: "16px", border: "2px dashed " + (upload.error ? "#ff3d6e" : BLUE), background: upload.dragActive ? "#eef3ff" : "#ffffff", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "8px", cursor: upload.uploading ? "progress" : "pointer", textAlign: "center", padding: "0 16px", boxSizing: "border-box" }}
>
  <div style={{ width: "54px", height: "54px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"/></svg></div>
  {upload.uploading ? (
    <>
      <div style={{ fontSize: "15px", fontWeight: 800, color: "#0b1024" }}>Reading your CV...</div>
      <div style={{ fontSize: "12px", color: "#6b7390" }}>{upload.fileName} · this can take a few seconds</div>
    </>
  ) : (
    <>
      <div style={{ fontSize: "15px", fontWeight: 800, color: "#0b1024" }}>{upload.fileName ? upload.fileName : "Drag & drop your CV here, or click to upload"}</div>
      <div style={{ fontSize: "12px", color: "#6b7390" }}>{upload.filledCount > 0 ? `Filled ${upload.filledCount} fields from your CV - review them below` : `PDF only · up to ${MAX_FILE_MB} MB`}</div>
    </>
  )}
  {upload.error && <div role="alert" style={{ fontSize: "12px", fontWeight: 700, color: "#d6204f" }}>{upload.error}</div>}
</div>
</div>
<div className="sh" style={{ "--c": "#22b8ff" } as CSSProperties}>Import from link<i></i></div>
<div className="sg">
<Fld id="s0_0" label="LinkedIn profile URL" c="#22b8ff" ph="linkedin.com/in/janedoe" />
<Fld id="s0_1" label="Online CV / portfolio link" c="#22b8ff" ph="https://" />
</div>
<div className="sg">
<Fld id="s0_2" label="Language" c="#22b8ff" ph="English" />
<Fld id="s0_3" label="Auto-fill sections" c="#22b8ff" ph="All sections" />
</div>
<div className="sh" style={{ "--c": "#22b8ff" } as CSSProperties}>Document details<i></i></div>
<div className="sg">
<Fld id="s0_4" label="CV title" c="#22b8ff" ph="Jane Doe - Product Designer" />
<Fld id="s0_5" label="Target role" c="#22b8ff" ph="Senior Product Designer" />
</div>
<div className="sh" style={{ "--c": "#22b8ff" } as CSSProperties}>Notes<i></i></div>
<div className="sg">
<Fld id="s0_17" label="Notes about this CV" c="#22b8ff" ph="Anything the parser should know, e.g. career gap, name change..." h={90} />
</div>
</div><div id="s1" style={{ scrollMarginTop: "210px", marginTop: "30px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-7 8-7s8 3 8 7"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>Profile Information</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 2 of 9 · Tell us about yourself</div></div></div><div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>Personal details<i></i></div>
<div className="sg">
<Fld id="s1_0" label="Full name" c="#4d7bff" ph="Jane Doe" />
<Fld id="s1_1" label="Headline" c="#4d7bff" ph="Product Designer" />
<Fld id="s1_2" label="Date of birth" c="#4d7bff" ph="DD / MM / YYYY" />
</div>
<div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>Contact<i></i></div>
<div className="sg">
<Fld id="s1_3" label="Email" c="#4d7bff" ph="jane@email.com" />
<Fld id="s1_4" label="Phone" c="#4d7bff" ph="+880 1700 000000" />
<Fld id="s1_5" label="Location" c="#4d7bff" ph="Dhaka, Bangladesh" />
</div>
<div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>Online presence<i></i></div>
<div className="sg">
<Fld id="s1_6" label="LinkedIn" c="#4d7bff" ph="linkedin.com/in/janedoe" />
<Fld id="s1_7" label="Portfolio website" c="#4d7bff" ph="janedoe.com" />
</div>
<div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>About you<i></i></div>
<div className="sg">
<Fld id="s1_9" label="Professional summary" c="#4d7bff" ph="Write a short summary about your experience, strengths and goals..." h={104} />
</div>
<div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>Address<i></i></div>
<div className="sg">
<Fld id="s1_10" label="Street address" c="#4d7bff" ph="House 12, Road 5" />
<Fld id="s1_11" label="City" c="#4d7bff" ph="Dhaka" />
<Fld id="s1_12" label="Postal code" c="#4d7bff" ph="1212" />
<Fld id="s1_13" label="Country" c="#4d7bff" ph="Bangladesh" />
</div>
<div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>Preferences<i></i></div>
<div className="sg">
<Fld id="s1_14" label="Preferred contact method" c="#4d7bff" ph="Email" />
<Fld id="s1_15" label="Availability" c="#4d7bff" ph="Immediately" />
<Fld id="s1_16" label="Expected salary" c="#4d7bff" ph="$60,000 / year" />
</div>
<div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>Identity<i></i></div>
<div className="sg">
<Fld id="s1_17" label="Middle name" c="#4d7bff" ph="Ahmed" />
<Fld id="s1_18" label="Preferred name" c="#4d7bff" ph="Jane" />
<Fld id="s1_19" label="Gender" c="#4d7bff" ph="Female" />
<Fld id="s1_20" label="Nationality" c="#4d7bff" ph="Bangladeshi" />
<Fld id="s1_21" label="Marital status" c="#4d7bff" ph="Single" />
<Fld id="s1_22" label="Passport / ID number" c="#4d7bff" ph="XX0000000" />
</div>
<div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>Work authorisation<i></i></div>
<div className="sg">
<Fld id="s1_23" label="Work permit status" c="#4d7bff" ph="Citizen" />
<Fld id="s1_24" label="Willing to relocate" c="#4d7bff" ph="Yes" />
<Fld id="s1_25" label="Willing to travel" c="#4d7bff" ph="Up to 25%" />
<Fld id="s1_26" label="Notice period" c="#4d7bff" ph="30 days" />
</div>
<div className="sh" style={{ "--c": "#4d7bff" } as CSSProperties}>Social links<i></i></div>
<div className="sg">
<Fld id="s1_27" label="Twitter / X" c="#4d7bff" ph="x.com/janedoe" />
<Fld id="s1_28" label="Behance" c="#4d7bff" ph="behance.net/janedoe" />
<Fld id="s1_29" label="Dribbble" c="#4d7bff" ph="dribbble.com/janedoe" />
<Fld id="s1_30" label="Medium" c="#4d7bff" ph="medium.com/@janedoe" />
</div>
</div><div id="s2" style={{ scrollMarginTop: "210px", marginTop: "30px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2 9 2 12 0v-5"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>Education</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 3 of 9 · Your academic background</div></div></div><div className="sh" style={{ "--c": "#9b5cff" } as CSSProperties}>Degree<i></i></div>
<div className="sg">
<Fld id="s2_0" label="Institution" c="#9b5cff" ph="University of Dhaka" />
<Fld id="s2_1" label="Degree" c="#9b5cff" ph="Bachelor of Science" />
<Fld id="s2_2" label="Field of study" c="#9b5cff" ph="Computer Science" />
</div>
<div className="sh" style={{ "--c": "#9b5cff" } as CSSProperties}>Duration<i></i></div>
<div className="sg">
<Fld id="s2_3" label="Start date" c="#9b5cff" ph="MM / YYYY" />
<Fld id="s2_4" label="End date" c="#9b5cff" ph="MM / YYYY" />
<Fld id="s2_5" label="Grade / CGPA" c="#9b5cff" ph="3.80 / 4.00" />
</div>
<div className="sh" style={{ "--c": "#9b5cff" } as CSSProperties}>Details<i></i></div>
<div className="sg">
<Fld id="s2_6" label="Achievements &amp; activities" c="#9b5cff" ph="Honors, clubs, thesis, relevant coursework..." h={104} />
</div>
<div className="sh" style={{ "--c": "#9b5cff" } as CSSProperties}>Awards &amp; honors<i></i></div>
<div className="sg">
<Fld id="s2_7" label="Award title" c="#9b5cff" ph="Dean's List" />
<Fld id="s2_8" label="Awarded by" c="#9b5cff" ph="University of Dhaka" />
<Fld id="s2_9" label="Year" c="#9b5cff" ph="2022" />
</div>
<div className="sh" style={{ "--c": "#9b5cff" } as CSSProperties}>Courses<i></i></div>
<div className="sg">
<Fld id="s2_10" label="Course name" c="#9b5cff" ph="Machine Learning" />
<Fld id="s2_11" label="Platform" c="#9b5cff" ph="Coursera" />
<Fld id="s2_12" label="Completion date" c="#9b5cff" ph="MM / YYYY" />
</div>
<div className="sh" style={{ "--c": "#9b5cff" } as CSSProperties}>Secondary education<i></i></div>
<div className="sg">
<Fld id="s2_13" label="School name" c="#9b5cff" ph="Dhaka College" />
<Fld id="s2_14" label="Board / curriculum" c="#9b5cff" ph="HSC" />
<Fld id="s2_15" label="Group / stream" c="#9b5cff" ph="Science" />
<Fld id="s2_16" label="Passing year" c="#9b5cff" ph="2018" />
<Fld id="s2_17" label="GPA" c="#9b5cff" ph="5.00 / 5.00" />
</div>
<div className="sh" style={{ "--c": "#9b5cff" } as CSSProperties}>Postgraduate<i></i></div>
<div className="sg">
<Fld id="s2_18" label="Institution" c="#9b5cff" ph="BRAC University" />
<Fld id="s2_19" label="Degree" c="#9b5cff" ph="Master of Science" />
<Fld id="s2_20" label="Thesis title" c="#9b5cff" ph="Human-centred design systems" />
<Fld id="s2_21" label="Supervisor" c="#9b5cff" ph="Prof. A. Rahman" />
</div>
<div className="sh" style={{ "--c": "#9b5cff" } as CSSProperties}>Extracurricular<i></i></div>
<div className="sg">
<Fld id="s2_22" label="Clubs &amp; societies" c="#9b5cff" ph="Design Society, Robotics Club" />
<Fld id="s2_23" label="Volunteering" c="#9b5cff" ph="Teach For Bangladesh" />
<Fld id="s2_24" label="Other academic notes" c="#9b5cff" ph="Scholarships, exchange programs, publications..." h={90} />
</div>
</div><div id="s3" style={{ scrollMarginTop: "210px", marginTop: "30px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h7l2 2h9v11H3z"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>Projects</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 4 of 9 · Show what you have built</div></div></div><div className="sh" style={{ "--c": "#ff2bd6" } as CSSProperties}>Project info<i></i></div>
<div className="sg">
<Fld id="s3_0" label="Project title" c="#ff2bd6" ph="Neon CV Builder" />
<Fld id="s3_1" label="Your role" c="#ff2bd6" ph="Lead Developer" />
<Fld id="s3_2" label="Project link" c="#ff2bd6" ph="github.com/janedoe/project" />
</div>
<div className="sh" style={{ "--c": "#ff2bd6" } as CSSProperties}>Timeline<i></i></div>
<div className="sg">
<Fld id="s3_3" label="Start date" c="#ff2bd6" ph="MM / YYYY" />
<Fld id="s3_4" label="End date" c="#ff2bd6" ph="MM / YYYY" />
</div>
<div className="sh" style={{ "--c": "#ff2bd6" } as CSSProperties}>Description<i></i></div>
<div className="sg">
<Fld id="s3_5" label="Technologies used" c="#ff2bd6" ph="React, Node.js, PostgreSQL" />
<Fld id="s3_6" label="What did you build?" c="#ff2bd6" ph="Describe the problem, your work and the result..." h={104} />
</div>
<div className="sh" style={{ "--c": "#ff2bd6" } as CSSProperties}>Team &amp; impact<i></i></div>
<div className="sg">
<Fld id="s3_7" label="Team size" c="#ff2bd6" ph="5" />
<Fld id="s3_8" label="Key result" c="#ff2bd6" ph="Reached 10,000 users" />
<Fld id="s3_9" label="Client / company" c="#ff2bd6" ph="Acme Inc." />
</div>
<div className="sh" style={{ "--c": "#ff2bd6" } as CSSProperties}>Media<i></i></div>
<div className="sg">
<Fld id="s3_10" label="Live demo link" c="#ff2bd6" ph="https://demo.example.com" />
<Fld id="s3_11" label="Screenshot URL" c="#ff2bd6" ph="https://img.example.com/shot.png" />
</div>
<div className="sh" style={{ "--c": "#ff2bd6" } as CSSProperties}>Project details<i></i></div>
<div className="sg">
<Fld id="s3_12" label="Project category" c="#ff2bd6" ph="Web application" />
<Fld id="s3_13" label="Project status" c="#ff2bd6" ph="Completed" />
<Fld id="s3_14" label="Client" c="#ff2bd6" ph="Acme Inc." />
<Fld id="s3_15" label="Budget" c="#ff2bd6" ph="$20,000" />
<Fld id="s3_16" label="Duration" c="#ff2bd6" ph="6 months" />
</div>
<div className="sh" style={{ "--c": "#ff2bd6" } as CSSProperties}>Contribution<i></i></div>
<div className="sg">
<Fld id="s3_17" label="Responsibilities" c="#ff2bd6" ph="Design, frontend, testing" />
<Fld id="s3_18" label="Methodology" c="#ff2bd6" ph="Agile / Scrum" />
<Fld id="s3_19" label="Version control" c="#ff2bd6" ph="Git / GitHub" />
<Fld id="s3_20" label="Hosting platform" c="#ff2bd6" ph="AWS" />
</div>
<div className="sh" style={{ "--c": "#ff2bd6" } as CSSProperties}>Outcomes<i></i></div>
<div className="sg">
<Fld id="s3_21" label="Users reached" c="#ff2bd6" ph="10,000+" />
<Fld id="s3_22" label="Revenue impact" c="#ff2bd6" ph="+18%" />
<Fld id="s3_23" label="Awards or recognition" c="#ff2bd6" ph="Best Product 2023" />
<Fld id="s3_24" label="Lessons learned" c="#ff2bd6" ph="What went well and what you would do differently..." h={90} />
</div>
</div><div id="s4" style={{ scrollMarginTop: "210px", marginTop: "30px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V4h6v3M3 13h18"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>Work Experience</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 5 of 9 · Where you have worked</div></div></div><div className="sh" style={{ "--c": "#ff3d6e" } as CSSProperties}>Position<i></i></div>
<div className="sg">
<Fld id="s4_0" label="Job title" c="#ff3d6e" ph="Senior Product Designer" />
<Fld id="s4_1" label="Company" c="#ff3d6e" ph="Acme Inc." />
<Fld id="s4_2" label="Location" c="#ff3d6e" ph="Dhaka, Bangladesh" />
</div>
<div className="sh" style={{ "--c": "#ff3d6e" } as CSSProperties}>Duration<i></i></div>
<div className="sg">
<Fld id="s4_3" label="Start date" c="#ff3d6e" ph="MM / YYYY" />
<Fld id="s4_4" label="End date" c="#ff3d6e" ph="Present" />
<Fld id="s4_5" label="Employment type" c="#ff3d6e" ph="Full-time" />
</div>
<div className="sh" style={{ "--c": "#ff3d6e" } as CSSProperties}>Responsibilities<i></i></div>
<div className="sg">
<Fld id="s4_6" label="Key achievements" c="#ff3d6e" ph="Led a team of 5, increased conversion by 32%..." h={104} />
</div>
<div className="sh" style={{ "--c": "#ff3d6e" } as CSSProperties}>Tools &amp; team<i></i></div>
<div className="sg">
<Fld id="s4_7" label="Tools used" c="#ff3d6e" ph="Figma, React, Jira" />
<Fld id="s4_8" label="Team size" c="#ff3d6e" ph="8" />
<Fld id="s4_9" label="Reported to" c="#ff3d6e" ph="Head of Design" />
</div>
<div className="sh" style={{ "--c": "#ff3d6e" } as CSSProperties}>Reference<i></i></div>
<div className="sg">
<Fld id="s4_10" label="Referee name" c="#ff3d6e" ph="Sarah Khan" />
<Fld id="s4_11" label="Referee email" c="#ff3d6e" ph="sarah@acme.com" />
<Fld id="s4_12" label="Referee phone" c="#ff3d6e" ph="+880 1800 000000" />
</div>
<div className="sh" style={{ "--c": "#ff3d6e" } as CSSProperties}>Company details<i></i></div>
<div className="sg">
<Fld id="s4_13" label="Company website" c="#ff3d6e" ph="acme.com" />
<Fld id="s4_14" label="Industry" c="#ff3d6e" ph="Software / SaaS" />
<Fld id="s4_15" label="Company size" c="#ff3d6e" ph="201 - 500 employees" />
<Fld id="s4_16" label="Department" c="#ff3d6e" ph="Design &amp; Product" />
</div>
<div className="sh" style={{ "--c": "#ff3d6e" } as CSSProperties}>Compensation<i></i></div>
<div className="sg">
<Fld id="s4_17" label="Starting salary" c="#ff3d6e" ph="$45,000" />
<Fld id="s4_18" label="Final salary" c="#ff3d6e" ph="$60,000" />
<Fld id="s4_19" label="Bonuses" c="#ff3d6e" ph="10% annual" />
<Fld id="s4_20" label="Reason for leaving" c="#ff3d6e" ph="Career growth" />
</div>
<div className="sh" style={{ "--c": "#ff3d6e" } as CSSProperties}>Role scope<i></i></div>
<div className="sg">
<Fld id="s4_21" label="Employment status" c="#ff3d6e" ph="Full-time, on-site" />
<Fld id="s4_22" label="Direct reports" c="#ff3d6e" ph="5" />
<Fld id="s4_23" label="Budget owned" c="#ff3d6e" ph="$150,000" />
<Fld id="s4_24" label="Key tools" c="#ff3d6e" ph="Figma, Jira, Notion" />
<Fld id="s4_25" label="Major accomplishments" c="#ff3d6e" ph="Shipped 3 products, reduced churn by 14%..." h={90} />
</div>
</div><div id="s5" style={{ scrollMarginTop: "210px", marginTop: "30px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="9" r="6"/><path d="M8.5 14L7 22l5-3 5 3-1.5-8"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>Certifications</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 6 of 9 · Licences and credentials</div></div></div><div className="sh" style={{ "--c": "#ff8a1f" } as CSSProperties}>Certificate<i></i></div>
<div className="sg">
<Fld id="s5_0" label="Certification name" c="#ff8a1f" ph="AWS Certified Developer" />
<Fld id="s5_1" label="Issuing organisation" c="#ff8a1f" ph="Amazon Web Services" />
<Fld id="s5_2" label="Credential ID" c="#ff8a1f" ph="ABC-123-XYZ" />
</div>
<div className="sh" style={{ "--c": "#ff8a1f" } as CSSProperties}>Validity<i></i></div>
<div className="sg">
<Fld id="s5_3" label="Issue date" c="#ff8a1f" ph="MM / YYYY" />
<Fld id="s5_4" label="Expiry date" c="#ff8a1f" ph="MM / YYYY" />
</div>
<div className="sh" style={{ "--c": "#ff8a1f" } as CSSProperties}>Verification<i></i></div>
<div className="sg">
<Fld id="s5_5" label="Credential URL" c="#ff8a1f" ph="https://verify.example.com/abc" />
</div>
<div className="sh" style={{ "--c": "#ff8a1f" } as CSSProperties}>Skills covered<i></i></div>
<div className="sg">
<Fld id="s5_6" label="Topics covered" c="#ff8a1f" ph="Cloud, Serverless, Security" />
<Fld id="s5_7" label="Score / grade" c="#ff8a1f" ph="92%" />
</div>
<div className="sh" style={{ "--c": "#ff8a1f" } as CSSProperties}>Notes<i></i></div>
<div className="sg">
<Fld id="s5_8" label="Additional notes" c="#ff8a1f" ph="Anything employers should know about this credential..." h={90} />
</div>
<div className="sh" style={{ "--c": "#ff8a1f" } as CSSProperties}>Issuer details<i></i></div>
<div className="sg">
<Fld id="s5_9" label="Issuer website" c="#ff8a1f" ph="aws.amazon.com" />
<Fld id="s5_10" label="Issuer country" c="#ff8a1f" ph="United States" />
<Fld id="s5_11" label="Certificate level" c="#ff8a1f" ph="Associate" />
<Fld id="s5_12" label="Exam code" c="#ff8a1f" ph="DVA-C02" />
</div>
<div className="sh" style={{ "--c": "#ff8a1f" } as CSSProperties}>Training<i></i></div>
<div className="sg">
<Fld id="s5_13" label="Training provider" c="#ff8a1f" ph="A Cloud Guru" />
<Fld id="s5_14" label="Study hours" c="#ff8a1f" ph="80" />
<Fld id="s5_15" label="Exam date" c="#ff8a1f" ph="MM / YYYY" />
<Fld id="s5_16" label="Retake count" c="#ff8a1f" ph="0" />
</div>
<div className="sh" style={{ "--c": "#ff8a1f" } as CSSProperties}>Renewal<i></i></div>
<div className="sg">
<Fld id="s5_17" label="Renewal required" c="#ff8a1f" ph="Every 3 years" />
<Fld id="s5_18" label="Renewal date" c="#ff8a1f" ph="MM / YYYY" />
<Fld id="s5_19" label="Continuing education credits" c="#ff8a1f" ph="20 CPE" />
<Fld id="s5_20" label="Certificate status" c="#ff8a1f" ph="Active" />
</div>
</div><div id="s6" style={{ scrollMarginTop: "210px", marginTop: "30px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>Skills</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 7 of 9 · What you are good at</div></div></div><div className="sh" style={{ "--c": "#f2c200" } as CSSProperties}>Technical skills<i></i></div>
<div className="sg">
<Fld id="s6_0" label="Skill" c="#f2c200" ph="JavaScript" />
<Fld id="s6_1" label="Proficiency" c="#f2c200" ph="Expert" />
<Fld id="s6_2" label="Years of experience" c="#f2c200" ph="6" />
</div>
<div className="sh" style={{ "--c": "#f2c200" } as CSSProperties}>Soft skills<i></i></div>
<div className="sg">
<Fld id="s6_3" label="Skill" c="#f2c200" ph="Leadership" />
<Fld id="s6_4" label="Proficiency" c="#f2c200" ph="Advanced" />
</div>
<div className="sh" style={{ "--c": "#f2c200" } as CSSProperties}>Languages<i></i></div>
<div className="sg">
<Fld id="s6_5" label="Language" c="#f2c200" ph="English" />
<Fld id="s6_6" label="Level" c="#f2c200" ph="Fluent" />
</div>
<div className="sh" style={{ "--c": "#f2c200" } as CSSProperties}>Strengths summary<i></i></div>
<div className="sg">
<Fld id="s6_10" label="Describe your top strengths" c="#f2c200" ph="What makes you stand out in your field..." h={90} />
</div>
</div><div id="s7" style={{ scrollMarginTop: "210px", marginTop: "30px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>Cover Letter</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 8 of 9 · Introduce yourself to employers</div></div></div><div className="sh" style={{ "--c": "#7ddc1f" } as CSSProperties}>Recipient<i></i></div>
<div className="sg">
<Fld id="s7_0" label="Hiring manager name" c="#7ddc1f" ph="Mr. John Smith" />
<Fld id="s7_1" label="Company name" c="#7ddc1f" ph="Acme Inc." />
<Fld id="s7_2" label="Job title applying for" c="#7ddc1f" ph="Product Designer" />
</div>
<div className="sh" style={{ "--c": "#7ddc1f" } as CSSProperties}>Letter<i></i></div>
<div className="sg">
<Fld id="s7_3" label="Subject line" c="#7ddc1f" ph="Application for Product Designer" />
<Fld id="s7_4" label="Letter body" c="#7ddc1f" ph="Dear Mr. Smith, I am excited to apply for..." h={190} />
</div>
<div className="sh" style={{ "--c": "#7ddc1f" } as CSSProperties}>Tone<i></i></div>
<div className="sg">
<Fld id="s7_5" label="Writing tone" c="#7ddc1f" ph="Professional" />
<Fld id="s7_6" label="Length" c="#7ddc1f" ph="Medium" />
</div>
<div className="sh" style={{ "--c": "#7ddc1f" } as CSSProperties}>Opening<i></i></div>
<div className="sg">
<Fld id="s7_7" label="Greeting" c="#7ddc1f" ph="Dear Mr. Smith," />
<Fld id="s7_8" label="Opening hook" c="#7ddc1f" ph="I was thrilled to see your opening for..." h={90} />
</div>
<div className="sh" style={{ "--c": "#7ddc1f" } as CSSProperties}>Closing<i></i></div>
<div className="sg">
<Fld id="s7_9" label="Closing line" c="#7ddc1f" ph="Thank you for your time and consideration." />
<Fld id="s7_10" label="Signature name" c="#7ddc1f" ph="Jane Doe" />
<Fld id="s7_11" label="Contact line" c="#7ddc1f" ph="jane@email.com · +880 1700 000000" />
</div>
<div className="sh" style={{ "--c": "#7ddc1f" } as CSSProperties}>Sender details<i></i></div>
<div className="sg">
<Fld id="s7_12" label="Your full name" c="#7ddc1f" ph="Jane Doe" />
<Fld id="s7_13" label="Your address" c="#7ddc1f" ph="House 12, Road 5, Dhaka" />
<Fld id="s7_14" label="Your email" c="#7ddc1f" ph="jane@email.com" />
<Fld id="s7_15" label="Your phone" c="#7ddc1f" ph="+880 1700 000000" />
<Fld id="s7_16" label="Date" c="#7ddc1f" ph="23 Nov 2026" />
</div>
<div className="sh" style={{ "--c": "#7ddc1f" } as CSSProperties}>Recipient details<i></i></div>
<div className="sg">
<Fld id="s7_17" label="Company address" c="#7ddc1f" ph="Level 4, Tower A, Gulshan" />
<Fld id="s7_18" label="Hiring manager title" c="#7ddc1f" ph="Head of Design" />
<Fld id="s7_19" label="Job reference number" c="#7ddc1f" ph="REF-2026-118" />
<Fld id="s7_20" label="Where you found the role" c="#7ddc1f" ph="LinkedIn" />
</div>
<div className="sh" style={{ "--c": "#7ddc1f" } as CSSProperties}>Highlights<i></i></div>
<div className="sg">
<Fld id="s7_21" label="Key achievement 1" c="#7ddc1f" ph="Increased conversion by 32% through a checkout redesign..." h={90} />
<Fld id="s7_22" label="Key achievement 2" c="#7ddc1f" ph="Led a team of 5 to launch a design system..." h={90} />
<Fld id="s7_23" label="Why this company" c="#7ddc1f" ph="Mission and product culture" />
</div>
</div><div id="s8" style={{ scrollMarginTop: "210px", marginTop: "30px" }}><div style={{ display: "flex", alignItems: "center", gap: "14px", margin: "0 0 20px" }}><div style={{ flex: "none", width: "46px", height: "46px", borderRadius: "50%", background: "#ffffff", border: "1.5px solid " + BLUE, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg></div><div><div style={{ fontSize: "19px", fontWeight: "800", color: "#0b1024" }}>CV Preview</div><div style={{ fontSize: "12px", color: "#6b7390", marginTop: "2px" }}>Step 9 of 9 · Review and download</div></div></div><div className="sh" style={{ "--c": "#00d68f" } as CSSProperties}>Preview<i></i></div>
<div className="sg">
<div style={{ height: "330px", borderRadius: "16px", background: "#f3f5fb", border: "1.5px solid " + BLUE, display: "flex", alignItems: "center", justifyContent: "center" }}><div style={{ width: "230px", height: "290px", background: "#fff", borderRadius: "6px", boxShadow: "0 2px 8px rgba(0,0,0,.12)", padding: "22px", boxSizing: "border-box" }}><div style={{ height: "14px", width: "55%", borderRadius: "4px", background: BLUE }}></div><div style={{ height: "8px", width: "35%", borderRadius: "4px", background: "#c9cfe4", marginTop: "8px" }}></div><div style={{ height: "8px", borderRadius: "4px", background: "#dfe3f0", width: "90%", marginTop: "10px" }}></div><div style={{ height: "8px", borderRadius: "4px", background: "#dfe3f0", width: "75%", marginTop: "10px" }}></div><div style={{ height: "8px", borderRadius: "4px", background: "#dfe3f0", width: "85%", marginTop: "10px" }}></div><div style={{ height: "8px", borderRadius: "4px", background: "#dfe3f0", width: "60%", marginTop: "10px" }}></div><div style={{ height: "8px", borderRadius: "4px", background: "#dfe3f0", width: "80%", marginTop: "10px" }}></div><div style={{ height: "8px", borderRadius: "4px", background: "#dfe3f0", width: "70%", marginTop: "10px" }}></div><div style={{ height: "8px", borderRadius: "4px", background: "#dfe3f0", width: "88%", marginTop: "10px" }}></div><div style={{ height: "8px", borderRadius: "4px", background: "#dfe3f0", width: "55%", marginTop: "10px" }}></div></div></div>
</div>
<div className="sh" style={{ "--c": "#00d68f" } as CSSProperties}>Template<i></i></div>
<div className="sg">
<Fld id="s8_0" label="Template style" c="#00d68f" ph="Neon Modern" />
<Fld id="s8_1" label="Accent colour" c="#00d68f" ph="Electric blue" />
</div>
<div className="sh" style={{ "--c": "#00d68f" } as CSSProperties}>Download<i></i></div>
<div className="sg">
<Fld id="s8_2" label="File format" c="#00d68f" ph="PDF" />
<Fld id="s8_3" label="File name" c="#00d68f" ph="Jane_Doe_CV" />
</div>
<div className="sh" style={{ "--c": "#00d68f" } as CSSProperties}>Sections to include<i></i></div>
<div className="sg">
<Fld id="s8_4" label="Education" c="#00d68f" ph="Show" />
<Fld id="s8_5" label="Projects" c="#00d68f" ph="Show" />
<Fld id="s8_6" label="Certifications" c="#00d68f" ph="Show" />
<Fld id="s8_7" label="Cover letter" c="#00d68f" ph="Attach" />
</div>
<div className="sh" style={{ "--c": "#00d68f" } as CSSProperties}>Sharing<i></i></div>
<div className="sg">
<Fld id="s8_8" label="Public link" c="#00d68f" ph="https://cv.example.com/janedoe" />
<Fld id="s8_9" label="Password protection" c="#00d68f" ph="Off" />
</div>
<div className="sh" style={{ "--c": "#00d68f" } as CSSProperties}>Layout<i></i></div>
<div className="sg">
<Fld id="s8_10" label="Page size" c="#00d68f" ph="A4" />
<Fld id="s8_11" label="Margins" c="#00d68f" ph="Normal" />
<Fld id="s8_12" label="Font family" c="#00d68f" ph="Inter" />
<Fld id="s8_13" label="Font size" c="#00d68f" ph="11 pt" />
<Fld id="s8_14" label="Line spacing" c="#00d68f" ph="1.15" />
</div>
<div className="sh" style={{ "--c": "#00d68f" } as CSSProperties}>Style<i></i></div>
<div className="sg">
<Fld id="s8_15" label="Primary colour" c="#00d68f" ph="#22b8ff" />
<Fld id="s8_16" label="Heading style" c="#00d68f" ph="Bold, uppercase" />
<Fld id="s8_17" label="Photo" c="#00d68f" ph="Include, circular" />
<Fld id="s8_18" label="Icons" c="#00d68f" ph="Show" />
</div>
<div className="sh" style={{ "--c": "#00d68f" } as CSSProperties}>Content checks<i></i></div>
<div className="sg">
<Fld id="s8_19" label="Spelling check" c="#00d68f" ph="Passed" />
<Fld id="s8_20" label="Missing sections" c="#00d68f" ph="None" />
<Fld id="s8_21" label="ATS compatibility" c="#00d68f" ph="92% score" />
<Fld id="s8_22" label="Page count" c="#00d68f" ph="2 pages" />
<Fld id="s8_23" label="Last saved" c="#00d68f" ph="Today, 6:55 PM" />
</div>
</div>
<div style={{ display: "flex", justifyContent: "flex-end", gap: "18px", marginTop: "34px" }}>
<div className="fb" style={{ width: "140px", background: "#fff", border: "1.5px solid " + BLUE }}>Back</div>
<button
  type="button"
  className="fb"
  disabled={submit.submitting}
  onClick={submit.onSubmit}
  style={{ width: "240px", background: BLUE, color: "#ffffff", border: "1.5px solid " + BLUE, cursor: submit.submitting ? "progress" : "pointer", opacity: submit.submitting ? 0.7 : 1, fontFamily: "inherit" }}
>
  {submit.submitting ? "Submitting..." : "Submit CV"}
</button>
</div>
{submit.message && (
  <div role="status" style={{ marginTop: "16px", textAlign: "right", fontSize: "13px", fontWeight: 700, color: submit.status === "error" ? "#d6204f" : "#047857" }}>
    {submit.message}
  </div>
)}
</div>
</div>

    </NeonCtx.Provider>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */
type UploadState = "idle" | "uploading" | "done" | "error";

export default function ProfileGeneratorPage() {
  const supabase = createClient();

  const [state, setState] = useState<UploadState>("idle");
  const [error, setError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [values, setValues] = useState<Record<string, string>>({});
  const [filled, setFilled] = useState<Record<string, boolean>>({});
  const [userEmail, setUserEmail] = useState("");
  const [userId, setUserId] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<"idle" | "success" | "error">("idle");
  const [submitMessage, setSubmitMessage] = useState("");

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  /* who is logged in (sent to n8n so it knows whose CV this is) */
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      setUserEmail(data.user?.email ?? "");
      setUserId(data.user?.id ?? "");
    });
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setValue = (id: string, v: string) => setValues((s) => ({ ...s, [id]: v }));

  /* ---------------- Upload ---------------- */
  const handleFile = async (f: File) => {
    setError("");

    // PDF only: check extension, MIME type and the real file header
    const nameOk = /\.pdf$/i.test(f.name);
    const typeOk = f.type === "application/pdf" || f.type === "";
    if (!nameOk || !typeOk || !(await looksLikePdf(f))) {
      setError("Only PDF files are accepted. Please upload your CV as a PDF.");
      setState("error");
      return;
    }
    if (f.size > MAX_FILE_MB * 1024 * 1024) {
      setError(`This file is too large. The maximum size is ${MAX_FILE_MB} MB.`);
      setState("error");
      return;
    }

    setFile(f);
    setState("uploading");

    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      // read the logged-in user right now, so email / id are never empty
      let email = userEmail;
      let uid = userId;
      if (!email || !uid) {
        const { data } = await supabase.auth.getUser();
        email = email || data.user?.email || "";
        uid = uid || data.user?.id || "";
      }

      const fd = new FormData();
      fd.append("cv", f, f.name);
      fd.append("fileName", f.name);
      fd.append("uploadDate", new Date().toISOString());
      fd.append("email", email);
      fd.append("user id", uid);
      fd.append("user_id", uid); // same value, easier to read in n8n

      // Don't set Content-Type yourself: the browser adds the multipart boundary
      const res = await fetch(UPLOAD_CV_WEBHOOK, { method: "POST", body: fd, signal: controller.signal });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);

      const text = await res.text();
      let payload: unknown = text;
      try {
        payload = JSON.parse(text);
      } catch {
        /* not JSON: mapToForm will try to handle the string */
      }

      const neon = mapToNeon(payload, userEmail, f.name);
      if (Object.keys(neon).length === 0) {
        throw new Error("The CV was uploaded, but no information came back. Please try again.");
      }

      setValues(neon);
      setFilled(Object.fromEntries(Object.keys(neon).map((id) => [id, true])));
      setState("done");
    } catch (err) {
      setState("error");
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("The request took too long. Please try again.");
      } else {
        setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      }
    } finally {
      clearTimeout(timer);
    }
  };

  const onInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = ""; // allow picking the same file again
    if (f) handleFile(f);
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(true);
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragActive(false);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const f = e.dataTransfer.files?.[0];
    if (f && state !== "uploading") handleFile(f);
  };

  /* ---------------- Submit: send every field (section + label + value) to n8n ---------------- */
  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitStatus("idle");
    setSubmitMessage("");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const payload = buildSubmitPayload(values, userEmail, userId, file?.name ?? "");
      const res = await fetch(SUBMIT_CV_WEBHOOK, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Submit failed (${res.status})`);

      setSubmitStatus("success");
      setSubmitMessage("Your CV was submitted successfully.");
    } catch (err) {
      setSubmitStatus("error");
      if (err instanceof DOMException && err.name === "AbortError") {
        setSubmitMessage("The request took too long. Please try again.");
      } else {
        setSubmitMessage(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      }
    } finally {
      clearTimeout(timer);
      setSubmitting(false);
    }
  };

  const startOver = () => {
    abortRef.current?.abort();
    setFile(null);
    setValues({});
    setFilled({});
    setError("");
    setState("idle");
  };

  const hiddenInput = (
    <input ref={inputRef} type="file" accept=".pdf,application/pdf" className="hidden" onChange={onInputChange} />
  );

  /* ---------------- Single page: neon timeline form, CV upload is its first step ---------------- */
  return (
    <>
      {hiddenInput}
      <NeonTimelineForm
        upload={{
          uploading: state === "uploading",
          dragActive,
          error: state === "error" ? error : "",
          fileName: file?.name ?? "",
          filledCount: Object.keys(filled).length,
          onPick: () => inputRef.current?.click(),
          onDragOver,
          onDragLeave,
          onDrop,
        }}
        submit={{ submitting, status: submitStatus, message: submitMessage, onSubmit: handleSubmit }}
        ctx={{ values, filled, setValue }}
      />
    </>
  );
}