// @ts-check
import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import codeblocks from 'starlight-codeblocks';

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
			components: {
				ThemeProvider: './src/components/ThemeProvider.astro',
				Header: './src/components/Header.astro',
				SiteTitle: './src/components/SiteTitle.astro',
				Footer: './src/components/Footer.astro',
			},
			plugins: [codeblocks()],
			expressiveCode: {
				themes: ['github-light'],
				styleOverrides: {
					borderRadius: '8px',
					borderColor: '#D9D5CC',
					codeBackground: '#F7F5F0',
				},
			},
			head: [
				{
					tag: 'link',
					attrs: { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
				},
				{
					tag: 'link',
					attrs: { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: true },
				},
				{
					tag: 'link',
					attrs: {
						rel: 'stylesheet',
						href: 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap',
					},
				},
			],
			customCss: ['./src/styles/preach.css'],
			sidebar,
		}),
	],
});
