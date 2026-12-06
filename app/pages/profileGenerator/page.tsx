"use client";

/*
  Profile Generator page  (profileGenerator/page.tsx)

  Flow:
    1. The user uploads a CV (PDF only) -> n8n  .../webhook/upload-cv-indeed
       n8n answers with the extracted info and the matching fields are filled in.
    2. Every section (Profile, Education, Projects, Work Experience, Certifications)
       has its own "Save section" button. Saved data is stored per user in the
       Supabase table "cv_profile_sections", so it is back the next time the user logs in.
    3. The last section (Skills) has "Submit Info": it saves everything and sends
       every field (section + label + value) as JSON to n8n  .../webhook/submitCV
    4. The Profile section has a photo upload (JPG / PNG / WEBP from the user's PC).
       The photo is sent to n8n  .../webhook/cv-photo every time a "Save section"
       button or "Submit Info" is clicked (together with the section data).

  Cover Letter and CV Preview are commented out for now (see the block below SECTIONS).
*/

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */
const UPLOAD_CV_WEBHOOK = "https://n8naurora.duckdns.org/webhook/upload-cv-indeed";
// const UPLOAD_CV_WEBHOOK = "https://n8naurora.duckdns.org/webhook-test/upload-cv-indeed";
const SUBMIT_CV_WEBHOOK = "https://n8naurora.duckdns.org/webhook/submitCV";
const PHOTO_WEBHOOK = "https://n8naurora.duckdns.org/webhook/cv-photo"; // called on every save button + submit
const SAVE_TABLE = "cv_profile_sections"; // columns: user_id, section, data (jsonb), updated_at
const MAX_FILE_MB = 5;
const MAX_PHOTO_MB = 5;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
const REQUEST_TIMEOUT_MS = 120_000;

/* ------------------------------------------------------------------ */
/* Form definition                                                     */
/* ------------------------------------------------------------------ */
/* [id, label, placeholder, textarea rows (optional)] - ids are the same as before */
type FieldDef = [id: string, label: string, placeholder: string, rows?: number];
type GroupDef = { title: string; extra?: boolean; fields: FieldDef[] };
type SectionDef = {
  key: string;
  name: string; // sent to n8n
  tab: string; // short name in the top bar
  subtitle: string;
  moreLabel: string;
  groups: GroupDef[];
};

const SECTIONS: SectionDef[] = [
  {
    key: "s0",
    name: "Upload CV",
    tab: "Upload CV",
    subtitle: "Start with your existing CV and we will fill in the rest for you.",
    moreLabel: "optional CV details",
    groups: [
      {
        title: "Optional CV details",
        extra: true,
        fields: [
          ["s0_0", "LinkedIn profile URL", "linkedin.com/in/janedoe"],
          ["s0_1", "Online CV / portfolio link", "https://"],
          ["s0_2", "Language", "English"],
          ["s0_4", "CV title", "Jane Doe - Product Designer"],
          ["s0_5", "Target role", "Senior Product Designer"],
          ["s0_17", "Notes about this CV", "Anything we should know, e.g. a career gap or a name change", 3],
        ],
      },
    ],
  },
  {
    key: "s1",
    name: "Profile Information",
    tab: "Profile",
    subtitle: "Your basic details and how employers can reach you.",
    moreLabel: "more details",
    groups: [
      {
        title: "Personal details",
        fields: [
          ["s1_0", "Full name", "Jane Doe"],
          ["s1_1", "Headline", "Product Designer"],
          ["s1_2", "Date of birth", "DD / MM / YYYY"],
        ],
      },
      {
        title: "Contact",
        fields: [
          ["s1_3", "Email", "jane@email.com"],
          ["s1_4", "Phone", "+880 1700 000000"],
          ["s1_5", "Location", "Dhaka, Bangladesh"],
        ],
      },
      {
        title: "Online presence",
        fields: [
          ["s1_6", "LinkedIn", "linkedin.com/in/janedoe"],
          ["s1_7", "Portfolio website", "janedoe.com"],
        ],
      },
      {
        title: "About you",
        fields: [["s1_9", "Professional summary", "A short summary of your experience, strengths and goals", 4]],
      },
      {
        title: "Address",
        extra: true,
        fields: [
          ["s1_10", "Street address", "House 12, Road 5"],
          ["s1_11", "City", "Dhaka"],
          ["s1_12", "Postal code", "1212"],
          ["s1_13", "Country", "Bangladesh"],
        ],
      },
      {
        title: "Preferences",
        extra: true,
        fields: [
          ["s1_14", "Preferred contact method", "Email"],
          ["s1_15", "Availability", "Immediately"],
          ["s1_16", "Expected salary", "$60,000 / year"],
        ],
      },
      {
        title: "Identity",
        extra: true,
        fields: [
          ["s1_17", "Middle name", ""],
          ["s1_18", "Preferred name", "Jane"],
          ["s1_19", "Gender", ""],
          ["s1_20", "Nationality", "Bangladeshi"],
          ["s1_21", "Marital status", ""],
          ["s1_22", "Passport / ID number", ""],
        ],
      },
      {
        title: "Work authorisation",
        extra: true,
        fields: [
          ["s1_23", "Work permit status", "Citizen"],
          ["s1_24", "Willing to relocate", "Yes"],
          ["s1_25", "Willing to travel", "Up to 25%"],
          ["s1_26", "Notice period", "30 days"],
        ],
      },
      {
        title: "Social links",
        extra: true,
        fields: [
          ["s1_27", "Twitter / X", "x.com/janedoe"],
          ["s1_28", "Behance", "behance.net/janedoe"],
          ["s1_29", "Dribbble", "dribbble.com/janedoe"],
          ["s1_30", "Medium", "medium.com/@janedoe"],
        ],
      },
    ],
  },
  {
    key: "s2",
    name: "Education",
    tab: "Education",
    subtitle: "Your academic background.",
    moreLabel: "more education details",
    groups: [
      {
        title: "Degree",
        fields: [
          ["s2_0", "Institution", "University of Dhaka"],
          ["s2_1", "Degree", "Bachelor of Science"],
          ["s2_2", "Field of study", "Computer Science"],
        ],
      },
      {
        title: "Duration",
        fields: [
          ["s2_3", "Start date", "MM / YYYY"],
          ["s2_4", "End date", "MM / YYYY"],
          ["s2_5", "Grade / CGPA", "3.80 / 4.00"],
        ],
      },
      {
        title: "Details",
        fields: [["s2_6", "Achievements & activities", "Honors, clubs, thesis, relevant coursework", 4]],
      },
      {
        title: "Awards & honors",
        extra: true,
        fields: [
          ["s2_7", "Award title", "Dean's List"],
          ["s2_8", "Awarded by", "University of Dhaka"],
          ["s2_9", "Year", "2022"],
        ],
      },
      {
        title: "Courses",
        extra: true,
        fields: [
          ["s2_10", "Course name", "Machine Learning"],
          ["s2_11", "Platform", "Coursera"],
          ["s2_12", "Completion date", "MM / YYYY"],
        ],
      },
      {
        title: "Secondary education",
        extra: true,
        fields: [
          ["s2_13", "School name", "Dhaka College"],
          ["s2_14", "Board / curriculum", "HSC"],
          ["s2_15", "Group / stream", "Science"],
          ["s2_16", "Passing year", "2018"],
          ["s2_17", "GPA", "5.00 / 5.00"],
        ],
      },
      {
        title: "Postgraduate",
        extra: true,
        fields: [
          ["s2_18", "Institution", "BRAC University"],
          ["s2_19", "Degree", "Master of Science"],
          ["s2_20", "Thesis title", ""],
          ["s2_21", "Supervisor", ""],
        ],
      },
      {
        title: "Extracurricular",
        extra: true,
        fields: [
          ["s2_22", "Clubs & societies", "Design Society, Robotics Club"],
          ["s2_23", "Volunteering", ""],
          ["s2_24", "Other academic notes", "Scholarships, exchange programs, publications", 3],
        ],
      },
    ],
  },
  {
    key: "s3",
    name: "Projects",
    tab: "Projects",
    subtitle: "Show what you have built.",
    moreLabel: "more project details",
    groups: [
      {
        title: "Project info",
        fields: [
          ["s3_0", "Project title", "CV Builder"],
          ["s3_1", "Your role", "Lead Developer"],
          ["s3_2", "Project link", "github.com/janedoe/project"],
        ],
      },
      {
        title: "Timeline",
        fields: [
          ["s3_3", "Start date", "MM / YYYY"],
          ["s3_4", "End date", "MM / YYYY"],
        ],
      },
      {
        title: "Description",
        fields: [
          ["s3_5", "Technologies used", "React, Node.js, PostgreSQL"],
          ["s3_6", "What did you build?", "Describe the problem, your work and the result", 4],
        ],
      },
      {
        title: "Team & impact",
        extra: true,
        fields: [
          ["s3_7", "Team size", "5"],
          ["s3_8", "Key result", "Reached 10,000 users"],
          ["s3_9", "Client / company", "Acme Inc."],
        ],
      },
      {
        title: "Media",
        extra: true,
        fields: [
          ["s3_10", "Live demo link", "https://demo.example.com"],
          ["s3_11", "Screenshot URL", "https://"],
        ],
      },
      {
        title: "Project details",
        extra: true,
        fields: [
          ["s3_12", "Project category", "Web application"],
          ["s3_13", "Project status", "Completed"],
          ["s3_14", "Client", "Acme Inc."],
          ["s3_15", "Budget", "$20,000"],
          ["s3_16", "Duration", "6 months"],
        ],
      },
      {
        title: "Contribution",
        extra: true,
        fields: [
          ["s3_17", "Responsibilities", "Design, frontend, testing"],
          ["s3_18", "Methodology", "Agile / Scrum"],
          ["s3_19", "Version control", "Git / GitHub"],
          ["s3_20", "Hosting platform", "AWS"],
        ],
      },
      {
        title: "Outcomes",
        extra: true,
        fields: [
          ["s3_21", "Users reached", "10,000+"],
          ["s3_22", "Revenue impact", "+18%"],
          ["s3_23", "Awards or recognition", ""],
          ["s3_24", "Lessons learned", "What went well and what you would do differently", 3],
        ],
      },
    ],
  },
  {
    key: "s4",
    name: "Work Experience",
    tab: "Experience",
    subtitle: "Where you have worked.",
    moreLabel: "more job details",
    groups: [
      {
        title: "Position",
        fields: [
          ["s4_0", "Job title", "Senior Product Designer"],
          ["s4_1", "Company", "Acme Inc."],
          ["s4_2", "Location", "Dhaka, Bangladesh"],
        ],
      },
      {
        title: "Duration",
        fields: [
          ["s4_3", "Start date", "MM / YYYY"],
          ["s4_4", "End date", "Present"],
          ["s4_5", "Employment type", "Full-time"],
        ],
      },
      {
        title: "Responsibilities",
        fields: [["s4_6", "Key achievements", "Led a team of 5, increased conversion by 32%", 4]],
      },
      {
        title: "Tools & team",
        extra: true,
        fields: [
          ["s4_7", "Tools used", "Figma, React, Jira"],
          ["s4_8", "Team size", "8"],
          ["s4_9", "Reported to", "Head of Design"],
        ],
      },
      {
        title: "Reference",
        extra: true,
        fields: [
          ["s4_10", "Referee name", ""],
          ["s4_11", "Referee email", ""],
          ["s4_12", "Referee phone", ""],
        ],
      },
      {
        title: "Company details",
        extra: true,
        fields: [
          ["s4_13", "Company website", "acme.com"],
          ["s4_14", "Industry", "Software / SaaS"],
          ["s4_15", "Company size", "201 - 500 employees"],
          ["s4_16", "Department", "Design & Product"],
        ],
      },
      {
        title: "Compensation",
        extra: true,
        fields: [
          ["s4_17", "Starting salary", "$45,000"],
          ["s4_18", "Final salary", "$60,000"],
          ["s4_19", "Bonuses", "10% annual"],
          ["s4_20", "Reason for leaving", "Career growth"],
        ],
      },
      {
        title: "Role scope",
        extra: true,
        fields: [
          ["s4_21", "Employment status", "Full-time, on-site"],
          ["s4_22", "Direct reports", "5"],
          ["s4_23", "Budget owned", "$150,000"],
          ["s4_24", "Key tools", "Figma, Jira, Notion"],
          ["s4_25", "Major accomplishments", "Shipped 3 products, reduced churn by 14%", 3],
        ],
      },
    ],
  },
  {
    key: "s5",
    name: "Certifications",
    tab: "Certifications",
    subtitle: "Licences and credentials.",
    moreLabel: "more certificate details",
    groups: [
      {
        title: "Certificate",
        fields: [
          ["s5_0", "Certification name", "AWS Certified Developer"],
          ["s5_1", "Issuing organisation", "Amazon Web Services"],
          ["s5_2", "Credential ID", "ABC-123-XYZ"],
        ],
      },
      {
        title: "Validity",
        fields: [
          ["s5_3", "Issue date", "MM / YYYY"],
          ["s5_4", "Expiry date", "MM / YYYY"],
        ],
      },
      {
        title: "Verification",
        fields: [["s5_5", "Credential URL", "https://verify.example.com/abc"]],
      },
      {
        title: "Skills covered",
        extra: true,
        fields: [
          ["s5_6", "Topics covered", "Cloud, Serverless, Security"],
          ["s5_7", "Score / grade", "92%"],
        ],
      },
      {
        title: "Notes",
        extra: true,
        fields: [["s5_8", "Additional notes", "Anything employers should know about this credential", 3]],
      },
      {
        title: "Issuer details",
        extra: true,
        fields: [
          ["s5_9", "Issuer website", "aws.amazon.com"],
          ["s5_10", "Issuer country", "United States"],
          ["s5_11", "Certificate level", "Associate"],
          ["s5_12", "Exam code", "DVA-C02"],
        ],
      },
      {
        title: "Training",
        extra: true,
        fields: [
          ["s5_13", "Training provider", ""],
          ["s5_14", "Study hours", "80"],
          ["s5_15", "Exam date", "MM / YYYY"],
          ["s5_16", "Retake count", "0"],
        ],
      },
      {
        title: "Renewal",
        extra: true,
        fields: [
          ["s5_17", "Renewal required", "Every 3 years"],
          ["s5_18", "Renewal date", "MM / YYYY"],
          ["s5_19", "Continuing education credits", ""],
          ["s5_20", "Certificate status", "Active"],
        ],
      },
    ],
  },
  {
    key: "s6",
    name: "Skills",
    tab: "Skills",
    subtitle: "What you are good at. Submit when everything looks right.",
    moreLabel: "more skills",
    groups: [
      {
        title: "Technical skills",
        fields: [
          ["s6_0", "Skill", "JavaScript"],
          ["s6_1", "Proficiency", "Expert"],
          ["s6_2", "Years of experience", "6"],
        ],
      },
      {
        title: "Soft skills",
        fields: [
          ["s6_3", "Skill", "Leadership"],
          ["s6_4", "Proficiency", "Advanced"],
        ],
      },
      {
        title: "Languages",
        fields: [
          ["s6_5", "Language", "English"],
          ["s6_6", "Level", "Fluent"],
        ],
      },
      {
        title: "Strengths summary",
        fields: [["s6_10", "Describe your top strengths", "What makes you stand out in your field", 4]],
      },
    ],
  },

  /*
    COMMENTED OUT for now: Cover Letter and CV Preview.
    To bring them back, move these two objects into the SECTIONS array above
    and add icons for "s7" and "s8" to ICONS.

  {
    key: "s7",
    name: "Cover Letter",
    tab: "Cover letter",
    subtitle: "Introduce yourself to employers.",
    moreLabel: "more cover letter options",
    groups: [
      { title: "Recipient", fields: [
        ["s7_0", "Hiring manager name", "Mr. John Smith"],
        ["s7_1", "Company name", "Acme Inc."],
        ["s7_2", "Job title applying for", "Product Designer"],
      ] },
      { title: "Letter", fields: [
        ["s7_3", "Subject line", "Application for Product Designer"],
        ["s7_4", "Letter body", "Dear Mr. Smith, I am excited to apply for", 8],
      ] },
      { title: "Tone", fields: [
        ["s7_5", "Writing tone", "Professional"],
        ["s7_6", "Length", "Medium"],
      ] },
      { title: "Opening", fields: [
        ["s7_7", "Greeting", "Dear Mr. Smith,"],
        ["s7_8", "Opening hook", "I was thrilled to see your opening for", 3],
      ] },
      { title: "Closing", fields: [
        ["s7_9", "Closing line", "Thank you for your time and consideration."],
        ["s7_10", "Signature name", "Jane Doe"],
        ["s7_11", "Contact line", "jane@email.com"],
      ] },
      { title: "Sender details", extra: true, fields: [
        ["s7_12", "Your full name", "Jane Doe"],
        ["s7_13", "Your address", "House 12, Road 5, Dhaka"],
        ["s7_14", "Your email", "jane@email.com"],
        ["s7_15", "Your phone", "+880 1700 000000"],
        ["s7_16", "Date", ""],
      ] },
      { title: "Recipient details", extra: true, fields: [
        ["s7_17", "Company address", ""],
        ["s7_18", "Hiring manager title", "Head of Design"],
        ["s7_19", "Job reference number", "REF-2026-118"],
        ["s7_20", "Where you found the role", "LinkedIn"],
      ] },
      { title: "Highlights", extra: true, fields: [
        ["s7_21", "Key achievement 1", "", 3],
        ["s7_22", "Key achievement 2", "", 3],
        ["s7_23", "Why this company", ""],
      ] },
    ],
  },
  {
    key: "s8",
    name: "CV Preview",
    tab: "Preview",
    subtitle: "Review and download.",
    moreLabel: "more preview options",
    groups: [
      { title: "Template", fields: [
        ["s8_0", "Template style", "Modern"],
        ["s8_1", "Accent colour", "Blue"],
      ] },
      { title: "Download", fields: [
        ["s8_2", "File format", "PDF"],
        ["s8_3", "File name", "Jane_Doe_CV"],
      ] },
      { title: "Sections to include", fields: [
        ["s8_4", "Education", "Show"],
        ["s8_5", "Projects", "Show"],
        ["s8_6", "Certifications", "Show"],
        ["s8_7", "Cover letter", "Attach"],
      ] },
      { title: "Sharing", extra: true, fields: [
        ["s8_8", "Public link", ""],
        ["s8_9", "Password protection", "Off"],
      ] },
      { title: "Layout", extra: true, fields: [
        ["s8_10", "Page size", "A4"],
        ["s8_11", "Margins", "Normal"],
        ["s8_12", "Font family", "Inter"],
        ["s8_13", "Font size", "11 pt"],
        ["s8_14", "Line spacing", "1.15"],
      ] },
      { title: "Style", extra: true, fields: [
        ["s8_15", "Primary colour", ""],
        ["s8_16", "Heading style", "Bold, uppercase"],
        ["s8_17", "Photo", "Include"],
        ["s8_18", "Icons", "Show"],
      ] },
      { title: "Content checks", extra: true, fields: [
        ["s8_19", "Spelling check", ""],
        ["s8_20", "Missing sections", ""],
        ["s8_21", "ATS compatibility", ""],
        ["s8_22", "Page count", ""],
        ["s8_23", "Last saved", ""],
      ] },
    ],
  },
  */
];

/* handy lookups built from SECTIONS */
const NEON_FIELDS = SECTIONS.flatMap((s) => s.groups.flatMap((g) => g.fields.map(([id, l]) => ({ id, s: s.key, l }))));
const SECTION_IDS: Record<string, string[]> = Object.fromEntries(
  SECTIONS.map((s) => [s.key, s.groups.flatMap((g) => g.fields.map((f) => f[0]))]),
);
const FIELD_INFO: Record<string, { section: string; extra: boolean }> = {};
SECTIONS.forEach((s) => s.groups.forEach((g) => g.fields.forEach((f) => (FIELD_INFO[f[0]] = { section: s.key, extra: !!g.extra }))));
const SAVEABLE = SECTIONS.filter((s) => s.key !== "s0"); // sections that count as "saved"
const snapOf = (key: string, vals: Record<string, string>) =>
  JSON.stringify(SECTION_IDS[key].map((id) => (vals[id] ?? "").trim()));
const EMPTY_SNAP: Record<string, string> = Object.fromEntries(SECTIONS.map((s) => [s.key, snapOf(s.key, {})]));

/* ------------------------------------------------------------------ */
/* Turn the n8n answer into form values                                */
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

/** Match the response keys with the 15 known values. */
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

/* where each of the 15 known values goes in the form */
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

/* other words n8n may use for a form label (letters/digits only) */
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
};

/** n8n response -> { fieldId: value } for the form. */
function mapToNeon(raw: unknown, userEmail: string): Record<string, string> {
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

  // 2) every other key whose name matches a form label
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

/** Every field of the form, with its section + label, ready to send to n8n. */
function buildSubmitPayload(
  values: Record<string, string>,
  email: string,
  userId: string,
  cvFileName: string,
  photoFileName: string,
) {
  const fields: { id: string; section: string; label: string; value: string }[] = [];
  const data: Record<string, Record<string, string>> = {};
  const seen: Record<string, number> = {};

  SECTIONS.forEach((s) => {
    s.groups.forEach((g) =>
      g.fields.forEach(([id, label]) => {
        const value = (values[id] ?? "").trim();
        fields.push({ id, section: s.name, label, value });

        // some labels repeat inside one section (e.g. two "Skill" fields): number the repeats
        const k = s.name + "|" + label;
        seen[k] = (seen[k] ?? 0) + 1;
        const key = seen[k] === 1 ? label : `${label} (${seen[k]})`;
        (data[s.name] ??= {})[key] = value;
      }),
    );
  });

  return {
    submittedAt: new Date().toISOString(),
    email,
    "user id": userId,
    cvFileName,
    photoFileName,
    fields, // flat list: [{ id, section, label, value }]
    data, // grouped: { "Profile Information": { "Full name": "..." } }
  };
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

/* ------------------------------------------------------------------ */
/* Icons                                                               */
/* ------------------------------------------------------------------ */
const ico = {
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.9,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};
const ICONS: Record<string, ReactNode> = {
  s0: <svg {...ico}><path d="M12 16V4M7 9l5-5 5 5M4 20h16" /></svg>,
  s1: <svg {...ico}><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-7 8-7s8 3 8 7" /></svg>,
  s2: <svg {...ico}><path d="M2 9l10-5 10 5-10 5z" /><path d="M6 11v5c3 2 9 2 12 0v-5" /></svg>,
  s3: <svg {...ico}><path d="M3 6h7l2 2h9v11H3z" /></svg>,
  s4: <svg {...ico}><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V4h6v3M3 13h18" /></svg>,
  s5: <svg {...ico}><circle cx="12" cy="9" r="6" /><path d="M8.5 14L7 22l5-3 5 3-1.5-8" /></svg>,
  s6: <svg {...ico}><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" /></svg>,
  /* s7: <svg {...ico}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></svg>, */
  /* s8: <svg {...ico}><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>, */
};

const Spinner = () => (
  <svg className="h-6 w-6 animate-spin text-[#2b5cff]" viewBox="0 0 24 24" fill="none" aria-hidden>
    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" className="opacity-25" />
    <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
  </svg>
);

/* ------------------------------------------------------------------ */
/* Form pieces                                                         */
/* ------------------------------------------------------------------ */
const inputCls =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#2b5cff] focus:outline-none focus:ring-2 focus:ring-[#2b5cff]/15";

function FieldInput({
  def,
  value,
  auto,
  onChange,
}: {
  def: FieldDef;
  value: string;
  auto: boolean;
  onChange: (id: string, v: string) => void;
}) {
  const [id, label, ph, rows] = def;
  return (
    <div className={rows ? "sm:col-span-2 lg:col-span-3" : ""}>
      <label htmlFor={`f_${id}`} className="mb-1 flex items-center gap-2 text-xs font-medium text-slate-600">
        {label}
        {auto && value ? (
          <span className="rounded bg-emerald-50 px-1.5 py-px text-[10px] font-semibold text-emerald-700">From your CV</span>
        ) : null}
      </label>
      {rows ? (
        <textarea
          id={`f_${id}`}
          rows={rows}
          value={value}
          placeholder={ph}
          autoComplete="off"
          onChange={(e) => onChange(id, e.target.value)}
          className={`${inputCls} resize-y leading-relaxed`}
        />
      ) : (
        <input
          id={`f_${id}`}
          type="text"
          value={value}
          placeholder={ph}
          autoComplete="off"
          onChange={(e) => onChange(id, e.target.value)}
          className={inputCls}
        />
      )}
    </div>
  );
}

function GroupBlock({
  group,
  values,
  filled,
  onChange,
}: {
  group: GroupDef;
  values: Record<string, string>;
  filled: Record<string, boolean>;
  onChange: (id: string, v: string) => void;
}) {
  return (
    <div>
      <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">{group.title}</h3>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {group.fields.map((f) => (
          <FieldInput key={f[0]} def={f} value={values[f[0]] ?? ""} auto={!!filled[f[0]]} onChange={onChange} />
        ))}
      </div>
    </div>
  );
}

function SectionCard({
  section,
  values,
  filled,
  onChange,
  expanded,
  onToggle,
  top,
  footer,
}: {
  section: SectionDef;
  values: Record<string, string>;
  filled: Record<string, boolean>;
  onChange: (id: string, v: string) => void;
  expanded: boolean;
  onToggle: () => void;
  top?: ReactNode;
  footer?: ReactNode;
}) {
  const primary = section.groups.filter((g) => !g.extra);
  const extras = section.groups.filter((g) => g.extra);
  const extraFilled = extras.reduce((n, g) => n + g.fields.filter((f) => (values[f[0]] ?? "").trim()).length, 0);

  return (
    <section id={`sec-${section.key}`} className="scroll-mt-24 rounded-2xl border border-slate-200 bg-white shadow-sm">
      <header className="flex items-start gap-3 border-b border-slate-100 px-6 py-5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#2b5cff]/10 text-[#2b5cff]">
          {ICONS[section.key]}
        </div>
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-slate-900">{section.name}</h2>
          <p className="mt-0.5 text-sm text-slate-500">{section.subtitle}</p>
        </div>
      </header>

      <div className="space-y-6 px-6 py-5">
        {top}
        {primary.map((g) => (
          <GroupBlock key={g.title} group={g} values={values} filled={filled} onChange={onChange} />
        ))}

        {extras.length > 0 && (
          <div>
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              className="flex items-center gap-1.5 text-sm font-medium text-[#2b5cff] hover:text-[#2350e0]"
            >
              <svg
                className={`h-4 w-4 transition-transform ${expanded ? "rotate-90" : ""}`}
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M7 4l6 6-6 6" />
              </svg>
              {expanded ? "Hide" : "Show"} {section.moreLabel}
              {extraFilled > 0 && <span className="text-slate-400">({extraFilled} filled)</span>}
            </button>
            {expanded && (
              <div className="mt-5 space-y-6">
                {extras.map((g) => (
                  <GroupBlock key={g.title} group={g} values={values} filled={filled} onChange={onChange} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {footer && (
        <footer className="flex flex-wrap items-center justify-between gap-3 rounded-b-2xl border-t border-slate-100 bg-slate-50/70 px-6 py-3.5">
          {footer}
        </footer>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */
type UploadState = "idle" | "uploading" | "done" | "error";
type SaveStatus = { kind: "saving" | "saved" | "device" | "error"; msg: string };

const localKey = (uid: string) => `cv-profile-sections:${uid}`;

export default function ProfileGeneratorPage() {
  const supabase = useMemo(() => createClient(), []);

  const [uploadState, setUploadState] = useState<UploadState>("idle");
  const [error, setError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [values, setValues] = useState<Record<string, string>>({});
  const [filled, setFilled] = useState<Record<string, boolean>>({});
  const [saved, setSaved] = useState<Record<string, string>>({}); // snapshot of what is saved, per section
  const [status, setStatus] = useState<Record<string, SaveStatus>>({});
  const [openExtra, setOpenExtra] = useState<Record<string, boolean>>({});
  const [loadingSaved, setLoadingSaved] = useState(true);

  const [userEmail, setUserEmail] = useState("");
  const [userId, setUserId] = useState("");

  const [photoFile, setPhotoFile] = useState<File | null>(null); // photo picked from the PC
  const [photoSentFile, setPhotoSentFile] = useState<File | null>(null); // the photo already sent to n8n
  const [photoPreview, setPhotoPreview] = useState("");
  const [photoError, setPhotoError] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<"idle" | "success" | "error">("idle");
  const [submitMessage, setSubmitMessage] = useState("");

  const [active, setActive] = useState(SECTIONS[0].key);

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const setValue = (id: string, v: string) => setValues((s) => ({ ...s, [id]: v }));

  /* ---------------- Load the user + the sections saved earlier ---------------- */
  useEffect(() => {
    let cancelled = false;

    const loadSaved = async (uid: string) => {
      const rows: Record<string, Record<string, string>> = {};
      try {
        const { data, error: dbError } = await supabase.from(SAVE_TABLE).select("section,data").eq("user_id", uid);
        if (dbError) throw dbError;
        ((data ?? []) as { section: string; data: Record<string, string> }[]).forEach((r) => {
          rows[r.section] = r.data ?? {};
        });
      } catch (err) {
        console.warn("Could not read saved sections from the database:", err);
      }
      // copy kept on this device (used when the database could not be reached)
      try {
        const raw = localStorage.getItem(localKey(uid));
        if (raw) {
          const local = JSON.parse(raw) as Record<string, Record<string, string>>;
          Object.keys(local).forEach((k) => {
            if (!(k in rows)) rows[k] = local[k];
          });
        }
      } catch {
        /* storage blocked */
      }
      return rows;
    };

    supabase.auth.getUser().then(async ({ data }) => {
      const u = data.user;
      if (cancelled) return;
      if (!u) {
        setLoadingSaved(false);
        return;
      }
      setUserEmail(u.email ?? "");
      setUserId(u.id);

      const rows = await loadSaved(u.id);
      if (cancelled) return;

      const merged: Record<string, string> = {};
      const snaps: Record<string, string> = {};
      const extraOpen: Record<string, boolean> = {};
      Object.entries(rows).forEach(([key, d]) => {
        if (!SECTION_IDS[key]) return;
        SECTION_IDS[key].forEach((id) => {
          const v = typeof d?.[id] === "string" ? d[id] : "";
          merged[id] = v;
          if (v.trim() && FIELD_INFO[id].extra) extraOpen[key] = true;
        });
        snaps[key] = snapOf(key, merged);
      });
      setValues((prev) => ({ ...merged, ...prev }));
      setSaved((prev) => ({ ...prev, ...snaps }));
      setOpenExtra((prev) => ({ ...extraOpen, ...prev }));
      setLoadingSaved(false);
    });

    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- Top bar: highlight the section being read ---------------- */
  useEffect(() => {
    const onScroll = () => {
      let k = SECTIONS[0].key;
      SECTIONS.forEach((s) => {
        const el = document.getElementById(`sec-${s.key}`);
        if (el && el.getBoundingClientRect().top <= 150) k = s.key;
      });
      setActive(k);
    };
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    onScroll();
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // keep the active tab visible inside the top bar
  useEffect(() => {
    const bar = navRef.current;
    const tab = document.getElementById(`tab-${active}`);
    if (bar && tab) bar.scrollTo({ left: tab.offsetLeft - bar.clientWidth / 2 + tab.clientWidth / 2, behavior: "smooth" });
  }, [active]);

  const goTo = (key: string) => document.getElementById(`sec-${key}`)?.scrollIntoView({ behavior: "smooth", block: "start" });

  /* ---------------- Saved / unsaved state per section ---------------- */
  const photoPending = photoFile !== null && photoFile !== photoSentFile; // picked but not sent yet
  const isDirty = (key: string) =>
    snapOf(key, values) !== (saved[key] ?? EMPTY_SNAP[key]) || (key === "s1" && photoPending);
  const hasData = (key: string) => saved[key] !== undefined && saved[key] !== EMPTY_SNAP[key];
  const savedCount = SAVEABLE.filter((s) => hasData(s.key) && !isDirty(s.key)).length;

  const dataOf = (key: string) =>
    Object.fromEntries(SECTION_IDS[key].map((id) => [id, (values[id] ?? "").trim()])) as Record<string, string>;

  /** Save the given sections: database first, plus a copy on this device. */
  const persist = async (keys: string[]): Promise<{ ok: boolean; where: "cloud" | "device"; message: string }> => {
    if (!userId) return { ok: false, where: "device", message: "Please sign in again to save." };
    const now = new Date().toISOString();
    const rows = keys.map((k) => ({ user_id: userId, section: k, data: dataOf(k), updated_at: now }));

    try {
      const raw = localStorage.getItem(localKey(userId));
      const all = raw ? (JSON.parse(raw) as Record<string, Record<string, string>>) : {};
      rows.forEach((r) => (all[r.section] = r.data));
      localStorage.setItem(localKey(userId), JSON.stringify(all));
    } catch {
      /* storage blocked */
    }

    const { error: dbError } = await supabase.from(SAVE_TABLE).upsert(rows, { onConflict: "user_id,section" });
    if (dbError) {
      console.warn("Could not save to the database:", dbError.message);
      return { ok: true, where: "device", message: dbError.message };
    }
    return { ok: true, where: "cloud", message: "" };
  };

  const applyResult = (keys: string[], r: { ok: boolean; where: "cloud" | "device"; message: string }) => {
    if (!r.ok) {
      setStatus((s) => ({ ...s, ...Object.fromEntries(keys.map((k) => [k, { kind: "error", msg: r.message } as SaveStatus])) }));
      return;
    }
    setSaved((s) => ({ ...s, ...Object.fromEntries(keys.map((k) => [k, snapOf(k, values)])) }));
    setStatus((s) => ({
      ...s,
      ...Object.fromEntries(keys.map((k) => [k, { kind: r.where === "cloud" ? "saved" : "device", msg: r.message } as SaveStatus])),
    }));
  };

  /* ---------------- Photo (Profile section) ---------------- */
  // preview of the picked photo (the object URL is released when the photo changes)
  useEffect(() => {
    if (!photoFile) {
      setPhotoPreview("");
      return;
    }
    const url = URL.createObjectURL(photoFile);
    setPhotoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photoFile]);

  const onPhotoChange = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = ""; // allow picking the same file again
    if (!f) return;
    if (!PHOTO_TYPES.includes(f.type)) {
      setPhotoError("Please choose a JPG, PNG or WEBP image.");
      return;
    }
    if (f.size > MAX_PHOTO_MB * 1024 * 1024) {
      setPhotoError(`This photo is too large. The maximum size is ${MAX_PHOTO_MB} MB.`);
      return;
    }
    setPhotoError("");
    setPhotoFile(f);
  };

  const removePhoto = () => {
    setPhotoFile(null);
    setPhotoSentFile(null);
    setPhotoError("");
  };

  /**
   * Send the photo (if one is picked) + the data of the given sections to the cv-photo webhook.
   * Called by every "Save section" button and by "Submit Info". Returns "" on success or an error message.
   */
  const sendToPhotoWebhook = async (keys: string[], trigger: string): Promise<string> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const fd = new FormData();
      if (photoFile) fd.append("photo", photoFile, photoFile.name);
      fd.append("hasPhoto", photoFile ? "true" : "false");
      fd.append("trigger", trigger); // "save-section" or "submit-cv"
      fd.append("sections", JSON.stringify(keys.map((k) => SECTIONS.find((s) => s.key === k)?.name ?? k)));
      fd.append("data", JSON.stringify(Object.fromEntries(keys.map((k) => [k, dataOf(k)]))));
      fd.append("sentAt", new Date().toISOString());
      if (userEmail) fd.append("email", userEmail);
      if (userId) fd.append("user id", userId);

      // Don't set Content-Type yourself: the browser adds the multipart boundary
      const res = await fetch(PHOTO_WEBHOOK, { method: "POST", body: fd, signal: controller.signal });
      if (!res.ok) throw new Error(`Photo upload failed (${res.status})`);

      if (photoFile) setPhotoSentFile(photoFile);
      return "";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return "the photo upload took too long.";
      return err instanceof Error ? err.message : "the photo upload failed.";
    } finally {
      clearTimeout(timer);
    }
  };

  const saveSection = async (key: string) => {
    setStatus((s) => ({ ...s, [key]: { kind: "saving", msg: "" } }));
    const result = await persist([key]);
    applyResult([key], result);
    if (!result.ok) return;

    const photoErr = await sendToPhotoWebhook([key], "save-section");
    if (photoErr) {
      setStatus((s) => ({ ...s, [key]: { kind: "error", msg: `Saved, but: ${photoErr}` } }));
    }
  };

  /* ---------------- Upload CV ---------------- */
  const handleFile = async (f: File) => {
    setError("");

    // PDF only: check extension, MIME type and the real file header
    const nameOk = /\.pdf$/i.test(f.name);
    const typeOk = f.type === "application/pdf" || f.type === "";
    if (!nameOk || !typeOk || !(await looksLikePdf(f))) {
      setError("Only PDF files are accepted. Please upload your CV as a PDF.");
      setUploadState("error");
      return;
    }
    if (f.size > MAX_FILE_MB * 1024 * 1024) {
      setError(`This file is too large. The maximum size is ${MAX_FILE_MB} MB.`);
      setUploadState("error");
      return;
    }

    setFile(f);
    setUploadState("uploading");

    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const fd = new FormData();
      fd.append("cv", f, f.name);
      fd.append("fileName", f.name);
      fd.append("uploadDate", new Date().toISOString());
      if (userEmail) fd.append("email", userEmail);
      if (userId) fd.append("user id", userId);

      // Don't set Content-Type yourself: the browser adds the multipart boundary
      const res = await fetch(UPLOAD_CV_WEBHOOK, { method: "POST", body: fd, signal: controller.signal });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);

      const text = await res.text();
      let payload: unknown = text;
      try {
        payload = JSON.parse(text);
      } catch {
        /* not JSON: the mapper will try to handle the string */
      }

      const neon = mapToNeon(payload, userEmail);
      const ids = Object.keys(neon);
      if (ids.length === 0) {
        throw new Error("The CV was uploaded, but no information came back. Please try again.");
      }

      // the CV overwrites the fields it has a value for; everything else stays as it was
      setValues((prev) => ({ ...prev, ...neon }));
      setFilled((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, true])) }));
      const extraOpen: Record<string, boolean> = {};
      ids.forEach((id) => {
        const info = FIELD_INFO[id];
        if (info?.extra) extraOpen[info.section] = true;
      });
      setOpenExtra((prev) => ({ ...prev, ...extraOpen }));
      setUploadState("done");
    } catch (err) {
      setUploadState("error");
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
    if (f && uploadState !== "uploading") handleFile(f);
  };

  /* ---------------- Submit Info: save everything + send it to n8n ---------------- */
  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitStatus("idle");
    setSubmitMessage("");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      // keep a saved copy of every section for the next login
      const keys = SECTIONS.map((s) => s.key);
      const result = await persist(keys);
      applyResult(keys, result);

      // send the photo + all sections to the cv-photo webhook
      const photoErr = result.ok ? await sendToPhotoWebhook(keys, "submit-cv") : "";

      const payload = buildSubmitPayload(values, userEmail, userId, file?.name ?? "", photoFile?.name ?? "");
      const res = await fetch(SUBMIT_CV_WEBHOOK, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Submit failed (${res.status})`);

      if (photoErr) {
        setSubmitStatus("error");
        setSubmitMessage(`Your information was submitted, but: ${photoErr}`);
      } else {
        setSubmitStatus("success");
        setSubmitMessage("Your information was submitted successfully.");
      }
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

  /* ---------------- Pieces of the layout ---------------- */
  const uploading = uploadState === "uploading";
  const filledCount = Object.keys(filled).length;

  const uploadSlot = (
    <div>
      <div
        role="button"
        tabIndex={0}
        onClick={() => !uploading && inputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !uploading) inputRef.current?.click();
        }}
        onDragOver={onDragOver}
        onDragEnter={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-6 py-10 text-center transition ${
          uploading ? "cursor-progress" : "cursor-pointer"
        } ${
          dragActive
            ? "border-[#2b5cff] bg-blue-50"
            : uploadState === "error"
              ? "border-red-300 bg-red-50/40"
              : "border-slate-300 bg-slate-50/60 hover:border-[#2b5cff] hover:bg-blue-50/40"
        }`}
      >
        {uploading ? (
          <>
            <Spinner />
            <p className="mt-1 text-sm font-semibold text-slate-800">Reading your CV...</p>
            <p className="max-w-full truncate text-xs text-slate-500">{file?.name} · this can take a few seconds</p>
          </>
        ) : uploadState === "done" && file ? (
          <>
            <svg className="h-8 w-8 text-emerald-500" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
              <path
                fillRule="evenodd"
                d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.7-9.3a1 1 0 00-1.4-1.4L9 10.6 7.7 9.3a1 1 0 00-1.4 1.4l2 2a1 1 0 001.4 0l4-4z"
                clipRule="evenodd"
              />
            </svg>
            <p className="max-w-full truncate text-sm font-semibold text-slate-800">{file.name}</p>
            <p className="text-sm text-slate-600">
              {filledCount} fields were filled from your CV. Check each section below and save it.
            </p>
            <p className="text-xs text-slate-400">Click here to upload a different CV</p>
          </>
        ) : (
          <>
            <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-full bg-[#2b5cff]/10 text-[#2b5cff]">
              {ICONS.s0}
            </div>
            <p className="text-sm text-slate-700">
              Drag and drop your CV here, or <span className="font-semibold text-[#2b5cff]">browse</span>
            </p>
            <p className="text-xs text-slate-400">PDF only, up to {MAX_FILE_MB} MB</p>
          </>
        )}
      </div>
      {uploadState === "error" && error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600">
          {error}
        </p>
      )}
    </div>
  );

  const photoSlot = (
    <div className="flex flex-wrap items-center gap-5">
      <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200 bg-slate-100 text-slate-400">
        {photoPreview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photoPreview} alt="Your profile photo preview" className="h-full w-full object-cover" />
        ) : (
          <svg className="h-10 w-10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="12" cy="8" r="4" />
            <path d="M4 21c0-4 4-7 8-7s8 3 8 7" />
          </svg>
        )}
      </div>
      <div className="min-w-0">
        <p className="text-xs font-medium text-slate-600">Profile photo</p>
        <p className="mt-0.5 text-xs text-slate-400">
          JPG, PNG or WEBP, up to {MAX_PHOTO_MB} MB. It is sent when you click Save section.
        </p>
        {photoFile && <p className="mt-1 max-w-full truncate text-xs text-slate-500">{photoFile.name}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => photoInputRef.current?.click()}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-[#2b5cff] hover:text-[#2b5cff]"
          >
            {photoFile ? "Change photo" : "Upload photo"}
          </button>
          {photoFile && (
            <button
              type="button"
              onClick={removePhoto}
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-red-600"
            >
              Remove
            </button>
          )}
        </div>
        {photoError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-600">
            {photoError}
          </p>
        )}
      </div>
    </div>
  );

  const statusNode = (key: string) => {
    const st = status[key];
    if (st?.kind === "saving") return <span className="text-sm text-slate-500">Saving...</span>;
    if (st?.kind === "error")
      return (
        <span role="alert" className="text-sm font-medium text-red-600">
          {st.msg}
        </span>
      );
    if (isDirty(key)) return <span className="text-sm text-amber-600">You have unsaved changes</span>;
    if (hasData(key)) {
      return st?.kind === "device" ? (
        <span className="text-sm text-amber-600">Saved on this device only (database not reachable)</span>
      ) : (
        <span className="text-sm font-medium text-emerald-600">Saved</span>
      );
    }
    return <span className="text-sm text-slate-400">Nothing saved yet</span>;
  };

  const saveButtonCls =
    "rounded-lg bg-[#2b5cff] px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-[#2350e0] disabled:cursor-not-allowed disabled:opacity-50";

  const footerFor = (key: string): ReactNode => {
    if (key === "s0") return undefined;
    if (key === "s6") {
      return (
        <>
          <span
            role="status"
            className={`text-sm ${
              submitStatus === "error" ? "font-medium text-red-600" : submitStatus === "success" ? "font-medium text-emerald-600" : "text-slate-500"
            }`}
          >
            {submitMessage || "This saves every section and sends your information."}
          </span>
          <button type="button" onClick={handleSubmit} disabled={submitting} className={saveButtonCls}>
            {submitting ? "Submitting..." : "Submit Info"}
          </button>
        </>
      );
    }
    const saving = status[key]?.kind === "saving";
    return (
      <>
        {statusNode(key)}
        <button type="button" onClick={() => saveSection(key)} disabled={!isDirty(key) || saving} className={saveButtonCls}>
          {saving ? "Saving..." : "Save section"}
        </button>
      </>
    );
  };

  /* ---------------- Render ---------------- */
  return (
    <div className="mx-auto w-full max-w-5xl pb-24">
      <input ref={inputRef} type="file" accept=".pdf,application/pdf" className="hidden" onChange={onInputChange} />
      <input
        ref={photoInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={onPhotoChange}
      />
      <div id="sec-top" />

      {/* intro + progress */}
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Build your profile</h1>
          <p className="mt-1 text-sm text-slate-500">
            Upload your CV to fill most of this in. Then check each section and save it. You can come back any time.
          </p>
        </div>
        <div className="w-full sm:w-56">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Progress</span>
            <span className="font-medium text-slate-700">
              {savedCount} of {SAVEABLE.length} sections saved
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-[#2b5cff] transition-all"
              style={{ width: `${(savedCount / SAVEABLE.length) * 100}%` }}
            />
          </div>
        </div>
      </div>

      {loadingSaved && <p className="mb-3 text-xs text-slate-400">Loading your saved information...</p>}

      {/* section bar */}
      <nav className="sticky top-0 z-30 -mx-1 border-b border-slate-200 bg-white/95 backdrop-blur" aria-label="Sections">
        <div
          ref={navRef}
          className="relative flex gap-1 overflow-x-auto px-1 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {SECTIONS.map((s, i) => {
            const on = active === s.key;
            const dirty = s.key !== "s0" && isDirty(s.key);
            const done = s.key !== "s0" && !dirty && hasData(s.key);
            return (
              <button
                key={s.key}
                id={`tab-${s.key}`}
                type="button"
                onClick={() => goTo(s.key)}
                className={`flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition ${
                  on ? "bg-[#2b5cff]/10 text-[#2b5cff]" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold ${
                    on ? "bg-[#2b5cff] text-white" : "bg-slate-200 text-slate-600"
                  }`}
                >
                  {i + 1}
                </span>
                {s.tab}
                {dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title="Unsaved changes" />}
                {done && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" title="Saved" />}
              </button>
            );
          })}
        </div>
      </nav>

      {/* sections */}
      <div className="mt-6 space-y-6">
        {SECTIONS.map((s) => (
          <SectionCard
            key={s.key}
            section={s}
            values={values}
            filled={filled}
            onChange={setValue}
            expanded={!!openExtra[s.key]}
            onToggle={() => setOpenExtra((o) => ({ ...o, [s.key]: !o[s.key] }))}
            top={s.key === "s0" ? uploadSlot : s.key === "s1" ? photoSlot : undefined}
            footer={footerFor(s.key)}
          />
        ))}
      </div>

      {/* back to top */}
      <button
        type="button"
        aria-label="Back to top"
        onClick={() => document.getElementById("sec-top")?.scrollIntoView({ behavior: "smooth", block: "start" })}
        className="fixed bottom-6 right-6 z-40 flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 shadow-md hover:text-[#2b5cff]"
      >
        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 19V5M5 12l7-7 7 7" />
        </svg>
      </button>
    </div>
  );
}