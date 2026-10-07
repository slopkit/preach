#!/usr/bin/env bun
// Turn a docs directory into Starlight content.
//
// Two modes:
//   metadata.json present -> generate a typed reference (contracts, modules,
//   kernel) from the metadata, then copy loose markdown pages.
//   no metadata.json -> copy a markdown tree and build a sidebar from it.
//
// Environment:
//   PREACH_DOCS         Docs source directory (default: docs)
//   PREACH_TITLE        Site title
//   PREACH_DESCRIPTION  Site description
//   PREACH_BASE         URL base path (default: /)
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';

const root = process.cwd();
const docsDir = resolve(root, process.env.PREACH_DOCS || 'docs');
const contentDir = join(root, 'src', 'content', 'docs');
const generatedDir = join(root, 'generated');
const siteTitle = process.env.PREACH_TITLE || 'Docs';
const siteDescription = process.env.PREACH_DESCRIPTION || '';
const base = (process.env.PREACH_BASE || '/').replace(/\/+$/, '');

if (!existsSync(docsDir)) {
	console.error(`preach: docs directory not found: ${docsDir}`);
	process.exit(1);
}

rmSync(contentDir, { recursive: true, force: true });
mkdirSync(contentDir, { recursive: true });
mkdirSync(generatedDir, { recursive: true });

const href = (path) => {
	const clean = String(path).replace(/^\/+|\/+$/g, '');
	return `${base}/${clean ? `${clean}/` : ''}`;
};

// Astro lowercases content slugs. Keep page titles as written and use the
// slug only for filenames, sidebar entries, and links.
const slugify = (name) => String(name).toLowerCase();

function yamlString(value) {
	return JSON.stringify(String(value));
}

function frontmatter(title, description) {
	const lines = [`title: ${yamlString(title)}`];
	if (description) lines.push(`description: ${yamlString(description)}`);
	return `---\n${lines.join('\n')}\n---\n\n`;
}

function writePage(relPath, content) {
	const target = join(contentDir, relPath);
	mkdirSync(join(target, '..'), { recursive: true });
	writeFileSync(target, content);
}

function splitFrontmatter(markdown) {
	const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
	if (!match) return { fm: null, body: markdown };
	return { fm: match[1], body: markdown.slice(match[0].length) };
}

function firstHeading(markdown) {
	const match = markdown.match(/^#\s+(.+?)\s*$/m);
	return match ? match[1].replace(/`/g, '') : null;
}

function stripFirstHeading(markdown) {
	return markdown.replace(/^#\s+.*\r?\n+/, '');
}

// Starlight needs a `title`. Take it from existing frontmatter, else the first
// heading, and drop that heading so the page does not show two.
function normalize(markdown, fallbackTitle) {
	const { fm, body } = splitFrontmatter(markdown);
	if (fm && /^title:/m.test(fm)) return markdown;
	const heading = firstHeading(body);
	const stripped = heading ? stripFirstHeading(body) : body;
	const extra = `title: ${yamlString(heading || fallbackTitle)}`;
	if (fm) return `---\n${fm.trimEnd()}\n${extra}\n---\n\n${stripped.trimStart()}`;
	return `---\n${extra}\n---\n\n${stripped.trimStart()}`;
}

function defaultText(value) {
	if (value == null) return null;
	if (typeof value === 'object' && 'text' in value) return value.text;
	return JSON.stringify(value, null, 2);
}

function optionBlock(option) {
	const facts = [`**Type:** \`${option.type}\``];
	const def = defaultText(option.default);
	if (def != null) facts.push(`**Default:** \`${def}\``);
	const example = defaultText(option.example);
	if (example != null) facts.push(`**Example:** \`${example}\``);
	if (option.readOnly) facts.push('**Read only.**');
	return `### \`${option.name}\`\n\n${(option.description || '').trim()}\n\n${facts.join('  \n')}\n`;
}

function optionsSection(heading, options) {
	if (!options || options.length === 0) return '';
	return `## ${heading}\n\n${options.map(optionBlock).join('\n')}`;
}

function contractPage(contract) {
	const implementers = contract.implementers.length
		? contract.implementers.map((name) => `- [\`${name}\`](${href(`modules/${slugify(name)}`)})`).join('\n')
		: '_None._';
	const body = [
		(contract.description || '').trim(),
		optionsSection('Need options', contract.options),
		'## Implementers',
		'',
		implementers,
	]
		.filter(Boolean)
		.join('\n\n');
	return frontmatter(contract.name, contract.description) + body;
}

function modulePage(module) {
	const facts = [
		`**Implements:** ${module.implements.length ? module.implements.map((c) => `\`${c}\``).join(', ') : 'nothing'}`,
		`**Needs:** ${module.needs.length ? module.needs.map((c) => `\`${c}\``).join(', ') : 'nothing'}`,
	];
	if (module.external) {
		facts.push('**External implementer.** It registers as `impl.<contract>.<name>` and has no instance.');
	}
	const body = [
		(module.description || '').trim(),
		facts.join('  \n'),
		optionsSection('Instance options', module.options),
	].join('\n\n');
	return frontmatter(module.name, module.description) + body;
}

function kernelPage(metadata) {
	const providers = metadata.kernel.providers.map(optionBlock).join('\n');
	const secretRef = metadata.kernel.secretRef
		.map((o) => `### \`${o.name}\`\n\n${(o.description || '').trim()}\n\n**Type:** \`${o.type}\`\n`)
		.join('\n');
	const body = [
		'Configuration shared by every cluster. A cluster imports the kernel, declares `providers.<contract>`, and instantiates `apps.<type>.<instance>`.',
		'## `providers`',
		'',
		'The default implementer for each contract. A single value or a preference-ordered list; the first entry is used unless a consumer overrides it with `needs.<contract>.provider`.',
		'',
		providers,
		'## `secretRef`',
		'',
		'A reference to one key in a Kubernetes Secret. Contracts carry `secretRef` values, never secret values.',
		'',
		secretRef,
	].join('\n');
	return frontmatter('Kernel', 'The cluster kernel: providers and secretRef.') + body;
}

function indexPage(metadata) {
	const list = (items, dir) =>
		items
			.map((entity) => {
				const summary = (entity.description || '').trim().split('\n')[0];
				return `- [\`${entity.name}\`](${href(`${dir}/${slugify(entity.name)}`)}): ${summary}`;
			})
			.join('\n');
	const body = [
		`This reference covers the podule kernel, its contracts, and the modules that implement them.`,
		'',
		'## Contracts',
		'',
		list(metadata.contracts, 'contracts'),
		'',
		'## Modules',
		'',
		list(metadata.modules, 'modules'),
		'',
		'## Kernel',
		'',
		`- [Configuration kernel](${href('kernel')})`,
		'',
	].join('\n');
	return frontmatter(siteTitle, siteDescription) + body;
}

function copyProse(names) {
	const copied = [];
	for (const name of names) {
		const source = join(docsDir, name);
		if (!existsSync(source)) continue;
		const slug = name.replace(/\.(md|mdx)$/, '');
		let text = readFileSync(source, 'utf8');
		// Links written for the plain-markdown output point at files that do
		// not exist in the Starlight tree. Send the reference index home.
		text = text.replace(/\]\(reference\/index\.md\)/g, `](${href('')})`);
		writePage(name, normalize(text, slug));
		copied.push(slug);
	}
	return copied;
}

function generateFromMetadata(metadata) {
	writePage('index.md', indexPage(metadata));
	for (const contract of metadata.contracts) {
		writePage(join('contracts', `${slugify(contract.name)}.md`), contractPage(contract));
	}
	for (const module of metadata.modules) {
		writePage(join('modules', `${slugify(module.name)}.md`), modulePage(module));
	}
	writePage('kernel.md', kernelPage(metadata));

	const prose = copyProse(['getting-started.md', 'metadata.md']);
	const proseLabels = {
		'getting-started': 'Get started',
		metadata: 'Metadata JSON',
	};

	const sidebar = [];
	if (prose.includes('getting-started')) {
		sidebar.push({ label: 'Get started', items: [{ label: 'Get started', slug: 'getting-started' }] });
	}
	sidebar.push({
		label: 'Contracts',
		items: metadata.contracts.map((c) => ({ label: c.name, slug: `contracts/${slugify(c.name)}` })),
	});
	sidebar.push({
		label: 'Modules',
		items: metadata.modules.map((m) => ({ label: m.name, slug: `modules/${slugify(m.name)}` })),
	});
	sidebar.push({ label: 'Kernel', items: [{ label: 'Kernel', slug: 'kernel' }] });
	const reference = prose
		.filter((slug) => slug !== 'getting-started')
		.map((slug) => ({ label: proseLabels[slug] || slug, slug }));
	if (reference.length) sidebar.push({ label: 'Reference', items: reference });
	return sidebar;
}

function walk(dir) {
	const found = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...walk(full));
		else if (/\.mdx?$/.test(entry.name)) found.push(full);
	}
	return found;
}

function generateFromMarkdown() {
	for (const file of walk(docsDir)) {
		const rel = relative(docsDir, file);
		writePage(rel, normalize(readFileSync(file, 'utf8'), basename(file, '.md')));
	}
	const items = walk(contentDir)
		.map((file) => relative(contentDir, file).replace(/\.(md|mdx)$/, '').split(sep).join('/'))
		.filter((slug) => slug !== 'index')
		.sort()
		.map((slug) => ({
			label: slug.split('/').pop(),
			slug,
		}));
	return [{ label: siteTitle, items }];
}

const metadataPath = join(docsDir, 'metadata.json');
const sidebar = existsSync(metadataPath)
	? generateFromMetadata(JSON.parse(readFileSync(metadataPath, 'utf8')))
	: generateFromMarkdown();

writeFileSync(join(generatedDir, 'sidebar.json'), JSON.stringify(sidebar, null, 2) + '\n');
console.log(`preach: generated ${sidebar.length} sidebar groups from ${docsDir}`);
