# Quillbeam

My SEO and AEO agency project.

**Live website:** https://quillbeam.netlify.app

This repository is an overview. The source code is private because the application is used with real business data.

## What it includes

- A public website, available in 48 languages, with contact and portal access forms
- A client portal
- A team dashboard for projects, tasks, deliverables and reports
- A weekly report sent by email

## The seven software agents

The agents follow fixed rules. They do not use an AI model.

1. Business development
2. SEO research
3. AEO research
4. Client success assistant
5. Reporting assistant
6. Manager assistant
7. HR assistant

## Built with

Next.js, Supabase and Netlify.

## Code samples

The full code is private. Two small, readable samples are here so the rules can be checked:

- `code-samples/seo-agent-rule.ts`: how the SEO research agent turns records into findings.
- `code-samples/manager.ts`: how the manager assistant turns findings into tasks.

`.installed.json` is a short record of the seven agents, what each one does, and how the daily run and report work.
