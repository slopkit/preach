#!/usr/bin/env node
// Post-build: write the guard marker and the agent-facing files into dist/.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

const root = process.cwd();
const dist = join(root, 'dist');
const contentDir = join(root, 'src', 'content', 'docs');
const manifestPath = join(root, 'generated', 'manifest.json');

if (!existsSync(dist)) {
	console.error('preach: dist/ not found; run the Astro build first');
	process.exit(1);
}
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
const base = (manifest.base || '/').replace(/\/+$/, '');
const site = (manifest.site || '').replace(/\/+$/, '');
const url = (slug) => {
	const clean = String(slug).replace(/(^|\/)index$/, '');
	return `${site}${base}/${clean ? `${clean}/` : ''}`;
};

// The marker that tells the publisher this prefix is preach-owned.
writeFileSync(
	join(dist, '.preach'),
	JSON.stringify({ 'managed-by': 'preach', project: manifest.project || manifest.title || '', revision: manifest.revision || '' }, null, 2) + '\n',
);

function walk(dir) {
	const found = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...walk(full));
		else if (/\.mdx?$/.test(entry.name)) found.push(full);
	}
	return found;
}

function splitFrontmatter(markdown) {
	const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
	if (!match) return { body: markdown, title: null };
	const title = match[1].match(/^title:\s*(.*)$/m);
	return { body: markdown.slice(match[0].length), title: title ? JSON.parse(title[1]) : null };
}

const pages = walk(contentDir).map((file) => {
	const slug = relative(contentDir, file).replace(/\.(md|mdx)$/, '').split(sep).join('/');
	const { body, title } = splitFrontmatter(readFileSync(file, 'utf8'));
	return { slug, title: title || slug, body: body.trim(), raw: readFileSync(file, 'utf8') };
});

for (const page of pages) {
	const target = join(dist, 'raw', `${page.slug}.md`);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, page.raw.endsWith('\n') ? page.raw : `${page.raw}\n`);
}

const index = [
	`# ${manifest.title || 'Docs'}`,
	'',
	manifest.description ? `> ${manifest.description}` : '',
	'',
	...pages.map((page) => `- [${page.title}](${url(page.slug)}): ${page.body.split('\n')[0]}`),
	'',
]
	.filter((line) => line !== '')
	.join('\n');
writeFileSync(join(dist, 'llms.txt'), `${index}\n`);

const full = [
	`# ${manifest.title || 'Docs'}`,
	'',
	manifest.description ? `> ${manifest.description}` : '',
	'',
	...pages.map((page) => `## ${page.title}\n\n${page.body}`),
	'',
]
	.filter((line) => line !== '')
	.join('\n');
writeFileSync(join(dist, 'llms-full.txt'), `${full}\n`);

console.log(`preach: finalize wrote .preach, llms.txt, llms-full.txt, ${pages.length} raw page(s)`);
