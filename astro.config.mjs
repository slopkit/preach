// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// The site is driven by environment so one repo renders many projects.
// `scripts/generate.mjs` writes src/content/docs and generated/sidebar.json
// before Astro starts.
const sidebarPath = new URL('./generated/sidebar.json', import.meta.url);
const sidebar = existsSync(sidebarPath)
	? JSON.parse(readFileSync(sidebarPath, 'utf8'))
	: [];

export default defineConfig({
	site: process.env.PREACH_SITE || undefined,
	base: process.env.PREACH_BASE || '/',
	integrations: [
		starlight({
			title: process.env.PREACH_TITLE || 'Docs',
			description: process.env.PREACH_DESCRIPTION || undefined,
			customCss: ['./src/styles/preach.css'],
			sidebar,
		}),
	],
});
