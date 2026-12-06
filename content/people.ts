import { LINKEDIN } from "@/lib/links";
import type { ProjectStatus } from "@/lib/statuses";

/**
 * The two of us, as the boards word it (range-light-desktop "The two of us";
 * the same panels on pages-about-desktop and range-phone). The home section
 * and /about both render these panels through components/people/TwoOfUs.
 */

export interface PersonWork {
  label: string;
  href: string;
  note: string;
}

/** One project in "Selected work" or "Client work", as the profile boards draw it. */
export interface ProfileProject {
  title: string;
  /** The case study, for Selected work. Client work has none. */
  href?: string;
  /** A public page for a client project, only when the owner supplies one. */
  url?: string;
  /** Selected work only: the project's status word (lib/statuses.ts). */
  status?: ProjectStatus;
  /** The swatch colour the board draws beside a selected project. */
  swatch?: string;
  text: string;
  /** Seth's Tally & Trace item also links its latest post. */
  latest?: { label: string; href: string };
  /** The labelled facts, in board order: Stack, Role, Started, Tested with. */
  details: [label: string, value: string][];
}

export interface ProfileRole {
  title: string;
  dates: string;
  text: string;
}

/** One photo of a profile gallery; `src` is a key of scripts/photos/manifest.json. */
export interface ProfilePhoto {
  src: string;
  alt: string;
  /** Empty until the owner supplies captions (deviation D2, owner 2026-11-26). */
  caption: string;
}

/** What a person's own page adds to the panel fields above. */
export interface Profile {
  /** The line under the role, where the board draws one. */
  headline?: string;
  work: ProfileProject[];
  /** Client work; the heading and list show only when there are entries. */
  clients: ProfileProject[];
  highlights: ProfileRole[];
  /** The line before the CV link: "Before that: ... from 2016." */
  earlier: string;
  education: string;
  gallery: ProfilePhoto[];
  /** The photo with Holly that closes the page. */
  holly: { src: string; alt: string; caption: string };
  skills: { label: string; items: string }[];
  /** The closing line, up to the link to the other person's page. */
  closing: string;
}

export interface Person {
  /** The panel's id, the credit lines' `#seth` and `#christine`. */
  id: "seth" | "christine";
  name: string;
  /** The first name, as the email button and the credit lines use it. */
  firstName: string;
  role: string;
  fact: string;
  pitch: string;
  openTo: string;
  /** "What I did here", in board order. */
  work: PersonWork[];
  email: string;
  linkedIn: string;
  gitHub: string;
  /** `src` is a key of scripts/photos/manifest.json. */
  photo: { src: string; alt: string };
  /**
   * The CV. Its link shows only when `ready` is true, and then the build
   * requires `public<path>` to exist (scripts/check-cv.ts). The CVs without a
   * street address are the owner's to supply (PRV-19).
   */
  cv: { path: string; ready: boolean };
  /** The person's own page (/seth, /christine). */
  profile: Profile;
}

export const PEOPLE: Person[] = [
  {
    id: "seth",
    name: "Seth Palileo",
    firstName: "Seth",
    role: "Lead Software Engineer",
    fact: "10+ years shipping production systems",
    pitch:
      "I build the apps on this page, from the database to the screen you tap. Then I hand them to Christine, which is where they get good.",
    openTo: "Full-time · Contract · Remote or relocation",
    work: [
      {
        label: "Tally & Trace",
        href: "/work/tallyandtrace",
        note: "Built it with React, FastAPI and PostgreSQL.",
      },
      {
        label: "Central Command",
        href: "/work/central-command",
        note: "Built it with Cloudflare Workers, Hono and React.",
      },
      {
        label: "This site",
        href: "/work/portfolio-site",
        note: "Built it with Next.js and Tailwind.",
      },
    ],
    email: "seth@studiosc.dev",
    linkedIn: LINKEDIN.seth,
    gitHub: "https://github.com/smpalileo",
    photo: { src: "/img/seth", alt: "Seth Palileo" },
    cv: { path: "/cv/seth.pdf", ready: false },
    profile: {
      headline: "Lead Software Engineer: full stack, cloud and AI",
      work: [
        {
          title: "Tally & Trace",
          href: "/work/tallyandtrace",
          status: "in-qa",
          swatch: "#1F4D3A",
          text: "Built it: a money app for a household and a small business that forecasts cash flow day by day.",
          latest: {
            label: "Latest: statement reconciliation, 18 November 2026",
            href: "/blog/tallyandtrace-statement-reconciliation",
          },
          details: [
            ["Stack", "React, FastAPI and PostgreSQL"],
            ["Started", "February 2026"],
          ],
        },
        {
          title: "Central Command",
          href: "/work/central-command",
          status: "in-qa",
          swatch: "#2F6FED",
          text: "Built it: a dashboard for one person's day, running on Cloudflare's free tier.",
          details: [
            ["Stack", "Cloudflare Workers, Hono and React"],
            ["Started", "June 2026"],
          ],
        },
        {
          title: "StudioSC Portfolio",
          href: "/work/portfolio-site",
          status: "live",
          swatch: "#1D1F23",
          text: "Built it: this site, with case studies and posts written in MDX. Christine's Playwright suite tests it.",
          details: [
            ["Stack", "Next.js and Tailwind"],
            ["Started", "February 2026"],
          ],
        },
      ],
      clients: [
        {
          title: "Space Reserve",
          text: "Multi-tenant facility booking and payments for the Japanese market. Six-role access control, a booking flow that can't double-book under concurrent requests, and retry-safe delivery to a partner service.",
          details: [
            ["Role", "Solutions architect, DevOps and lead engineer"],
            [
              "Stack",
              "NestJS, PostgreSQL, Next.js, React Native, Google Cloud",
            ],
          ],
        },
        {
          title: "PSJ",
          text: "Multi-shop room reservations and payments. Fixed reservations stuck mid-cancellation and a timezone double-conversion bug, and kept each shop's data separate.",
          details: [
            ["Role", "Solutions architect, DevOps and lead engineer"],
            ["Stack", "Next.js, Prisma, MySQL, Stripe"],
          ],
        },
        {
          title: "Entame Choice",
          text: "A two-sided artist booking marketplace. Owned billing and finance, including refunds, withholding tax and the Veritrans payment gateway.",
          details: [
            ["Role", "Solutions architect, DevOps and lead engineer"],
            ["Stack", "NestJS, TypeORM, MySQL, Docker"],
          ],
        },
        {
          // CV level only, no public link (owner CV, 2026-11-30).
          title: "BIS",
          text: "A white-label membership, points and coupon platform for karaoke chains. Led a transactional legacy-member migration and built the metrics and usage-history APIs.",
          details: [
            ["Role", "Solutions architect, DevOps and lead engineer"],
            ["Stack", "Next.js, Prisma, MySQL, Upstash Redis"],
          ],
        },
      ],
      highlights: [
        {
          title: "Tech Lead, First Mate Technologies",
          dates: "Oct 2025 – present",
          text: "Leads AI customer-service tools used daily by 1K+ agents across 500K+ conversations a month, cutting median first response from 5 minutes to 3 seconds, and rebuilt a pet social app that now serves 10K+ pet owners in the US.",
        },
        {
          title: "Software Engineer 3, Asurion",
          dates: "Dec 2022 – Oct 2025",
          text: "Designed and led generative-AI features across 10M+ accounts at a 99.9% SLA, and consolidated 20+ serverless functions into one AWS CDK stack, saving about $300K a year.",
        },
        {
          title: "Senior Software Engineer, SiteMinder",
          dates: "Sep 2021 – Aug 2022",
          text: "Built 24/7 OTA scrapers tracking 300K+ properties for 200+ hotel clients, and moved them from Puppeteer to Playwright.",
        },
      ],
      earlier:
        "Before that: iRipple, Stratpoint (payments for Globe Telecom), Acquire BPO and Migo, from 2016.",
      education: "BS Computer Science, University of the Philippines Los Baños",
      gallery: [
        {
          src: "/img/seth",
          alt: "Seth smiling, his chin resting on his hand",
          caption: "",
        },
        {
          src: "/img/seth-holly",
          alt: "Seth on the sofa with Holly on his lap",
          caption: "",
        },
        {
          src: "/img/holly-collar",
          alt: "Holly on the sofa in a red gingham flower collar",
          caption: "",
        },
        {
          src: "/img/holly-chair",
          alt: "Holly on an outdoor cafe chair with her tongue out",
          caption: "",
        },
      ],
      holly: {
        src: "/img/seth-holly",
        alt: "Seth on the sofa with Holly on his lap",
        caption: "With Holly, off the clock",
      },
      skills: [
        {
          label: "AI & LLMs",
          items:
            "Generative AI (LLM) integration, Claude Code, multi-model orchestration and review (Claude, OpenAI, DeepSeek), a multi-model audit harness where Claude, Codex and DeepSeek independently review every plan and pull request, model routing by cost and risk, prompt engineering, AI-assisted customer service, chatbots, ML recommendation engines",
        },
        {
          label: "Automation & Workflows",
          items:
            "Ticket-to-PR AI pipelines (Trello, Linear, GitHub), including Trailhead, a self-built pipeline that turns tickets into reviewed pull requests; human-in-the-loop approval gates, event-driven automation (AWS Lambda, SQS, SNS, Upstash QStash), scheduled jobs, CI/CD automation, Playwright UI verification judged by AI verifiers, artifact-driven development with a clickable mock-up before every feature",
        },
        {
          label: "TechOps & Infrastructure",
          items:
            "Docker, ephemeral containers, Linux (Debian), systemd, Tailscale, Kubernetes, Terraform, AWS (Lambda, ECS, S3, RDS, CDK), Google Cloud (Cloud Run, Cloud Build, Secret Manager), Cloudflare (Workers, D1, KV), Vercel, Render, Supabase, a self-hosted Docker Compose stack behind Traefik, monitoring (Sentry, CloudWatch)",
        },
        {
          label: "Engineering",
          items:
            "TypeScript, Node.js, NestJS, Express.js, Python (FastAPI), REST and GraphQL APIs, React, Next.js, Vue.js, React Native and Expo, Tailwind, PostgreSQL, MySQL, MongoDB, Redis, Prisma, Drizzle, Stripe, Turborepo and pnpm monorepos",
        },
        {
          label: "Security & Governance",
          items:
            "Credential isolation, secrets management, IAM and least privilege, RBAC, OAuth, audit trails, human review before production changes, security headers and a content security policy, rate limiting, rotating refresh tokens in httpOnly cookies",
        },
        {
          label: "Project Leadership",
          items:
            "Requirements gathering, delivery planning, estimation, stakeholder communication, technical documentation, mentoring, Agile Scrum, Kanban, Lean IT (APMG certified)",
        },
      ],
      closing: "The other half of StudioSC is Christine, who tests all of it.",
    },
  },
  {
    id: "christine",
    name: "Christine Nacar-Palileo",
    firstName: "Christine",
    role: "Senior QA Engineer",
    fact: "11+ years building test automation",
    pitch:
      "I test what Seth builds, and I write the checks that keep it working. If something on your site can break, I would rather find it than your users.",
    openTo: "Full-time · Contract · Remote or relocation",
    work: [
      {
        label: "Tally & Trace",
        href: "/work/tallyandtrace",
        note: "Testing it now, including the check that amounts keep one right edge on desktop and phone.",
      },
      {
        label: "Central Command",
        href: "/work/central-command",
        note: "Testing it now, before it goes live.",
      },
      {
        label: "This site",
        href: "/work/portfolio-site",
        note: "Keeps its Playwright suite green.",
      },
    ],
    email: "christine@studiosc.dev",
    linkedIn: LINKEDIN.christine,
    gitHub: "https://github.com/cdtncr",
    photo: { src: "/img/christine", alt: "Christine Nacar-Palileo" },
    cv: { path: "/cv/christine.pdf", ready: false },
    profile: {
      work: [
        {
          title: "Tally & Trace",
          href: "/work/tallyandtrace",
          status: "in-qa",
          swatch: "#1F4D3A",
          text: "Testing it now, including the check that amounts keep one right edge on desktop and phone.",
          details: [["Started", "February 2026"]],
        },
        {
          title: "Central Command",
          href: "/work/central-command",
          status: "in-qa",
          swatch: "#2F6FED",
          text: "Testing it now, before it goes live.",
          details: [["Started", "June 2026"]],
        },
        {
          title: "StudioSC Portfolio",
          href: "/work/portfolio-site",
          status: "live",
          swatch: "#1D1F23",
          text: "Keeps its Playwright suite green.",
          details: [
            ["Tested with", "Playwright"],
            ["Started", "February 2026"],
          ],
        },
      ],
      clients: [],
      highlights: [
        {
          title: "Senior QA Engineer, SiteMinder",
          dates: "Apr 2021 – present",
          text: "Architected the Cypress end-to-end and component test frameworks in TypeScript, cutting regression cycles, and helped move the suites to Playwright with AI-assisted refactoring.",
        },
        {
          title: "Senior QA Analyst, RedPoint Global",
          dates: "Jul 2018 – Apr 2021",
          text: "Led front-end automation in Cypress and built the back-end REST API test suites.",
        },
        {
          title: "Senior QA Engineer, Betica Technology Solutions",
          dates: "May 2015 – Mar 2018",
          text: "Automated web testing with Selenium WebDriver and Katalon, and mentored the junior testers.",
        },
      ],
      earlier:
        "Before that: big-data testing at BPI, QA at YONDU and systems integration at GXS, from 2012.",
      education: "BS Information Technology, Mapúa Institute of Technology",
      gallery: [
        {
          src: "/img/christine",
          alt: "Christine Nacar-Palileo, smiling",
          caption: "",
        },
        {
          src: "/img/christine-holly",
          alt: "Christine and Holly cheek to cheek in a selfie",
          caption: "",
        },
        {
          src: "/img/christine-alt",
          alt: "Christine at a cafe table with iced coffee and toast",
          caption: "",
        },
        {
          src: "/img/holly-garden",
          alt: "Holly at a table with a garden behind her",
          caption: "",
        },
      ],
      holly: {
        src: "/img/christine-holly",
        alt: "Christine and Holly cheek to cheek in a selfie",
        caption: "With Holly, off the clock",
      },
      skills: [
        {
          label: "Automation Frameworks",
          items:
            "Cypress (end-to-end and component), Playwright, Selenium WebDriver, Katalon",
        },
        {
          label: "AI Tools",
          items:
            "Copilot, Claude, Gemini, Glean; AI-assisted QA, with AI verifiers judging Playwright screenshots against acceptance criteria",
        },
        {
          label: "Languages & APIs",
          items: "TypeScript, JavaScript, REST, SQL",
        },
        {
          label: "CI/CD",
          items:
            "Buildkite, Git, release QA on Vercel, Render and Cloudflare deploys",
        },
        {
          label: "Testing Utilities",
          items: "Postman, Lighthouse, Puppeteer, Percy, Xray, TestRail, Jira",
        },
        {
          label: "Databases",
          items: "SQL Server, MongoDB, Supabase and Postgres data QA",
        },
        {
          label: "Studio QA",
          items:
            "Acceptance-criteria and scenario-test design for every StudioSC app, visual regression and mock-up fidelity checks, Lighthouse performance budgets, accessibility testing with axe, mobile app QA on Expo, Linear workflow",
        },
      ],
      closing:
        "The other half of StudioSC is Seth, who builds everything she tests.",
    },
  },
];
