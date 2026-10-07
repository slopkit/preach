#!/usr/bin/env node
// Turn a preach manifest into Starlight content.
//
// The manifest is JSON on PREACH_MANIFEST. Each source names a format and a
// resolved path; an adapter emits pages and one sidebar group per source.
//
//   markdown  a directory of .md/.mdx, minus a blacklist
//   nix       a podule metadata.json directory
//   cli       a structured clap JSON file
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

const root = process.cwd();
const manifestPath = process.env.PREACH_MANIFEST;
if (!manifestPath) {
	console.error('preach: PREACH_MANIFEST is required');
	process.exit(1);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const base = (manifest.base || '/').replace(/\/+$/, '');
const contentDir = join(root, 'src', 'content', 'docs');
const generatedDir = join(root, 'generated');
const publicDir = join(root, 'public');

const DEFAULT_EXCLUDE = ['superpowers', '.superpowers', 'node_modules', '.git'];

rmSync(contentDir, { recursive: true, force: true });
mkdirSync(contentDir, { recursive: true });
mkdirSync(generatedDir, { recursive: true });
mkdirSync(publicDir, { recursive: true });
const dataDir = join(root, 'src', 'data');
mkdirSync(dataDir, { recursive: true });
writeFileSync(join(dataDir, 'catalog.json'), '{"contracts":{}}\n');

const href = (path) => {
	const clean = String(path).replace(/^\/+|\/+$/g, '');
	return `${base}/${clean ? `${clean}/` : ''}`;
};
const slugify = (name) => String(name).toLowerCase();
const titleCase = (name) =>
	String(name)
		.split(/[/-]/)
		.map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
		.join(' ');

function frontmatter(title, description) {
	const lines = [`title: ${JSON.stringify(String(title))}`];
	if (description) lines.push(`description: ${JSON.stringify(String(description))}`);
	return `---\n${lines.join('\n')}\n---\n\n`;
}

function writePage(relPath, content) {
	const target = join(contentDir, relPath);
	mkdirSync(dirname(target), { recursive: true });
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

function normalize(markdown, fallbackTitle) {
	const { fm, body } = splitFrontmatter(markdown);
	if (fm && /^title:/m.test(fm)) return markdown;
	const heading = firstHeading(body);
	const stripped = heading ? body.replace(/^#\s+.*\r?\n+/, '') : body;
	const extra = `title: ${JSON.stringify(String(heading || fallbackTitle))}`;
	if (fm) return `---\n${fm.trimEnd()}\n${extra}\n---\n\n${stripped.trimStart()}`;
	return `---\n${extra}\n---\n\n${stripped.trimStart()}`;
}

function defaultText(value) {
	if (value == null) return null;
	if (typeof value === 'object' && 'text' in value) return value.text;
	return JSON.stringify(value, null, 2);
}

// ---------------------------------------------------------------------------
// markdown
// ---------------------------------------------------------------------------
function isExcluded(relPath, extra) {
	const parts = relPath.split(sep);
	return [...DEFAULT_EXCLUDE, ...(extra || [])].some((name) => parts.includes(name));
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

function markdownAdapter(source) {
	const dir = source.path;
	if (!existsSync(dir)) throw new Error(`preach: markdown source not found: ${dir}`);
	const items = [];
	for (const file of walk(dir)) {
		const rel = relative(dir, file);
		if (isExcluded(rel, source.exclude)) continue;
		const slug = rel.replace(/\.(md|mdx)$/, '').split(sep).join('/');
		const markdown = readFileSync(file, 'utf8');
		writePage(`${slug}.md`, normalize(markdown, basename(rel, '.md')));
		const { body } = splitFrontmatter(markdown);
		const label = firstHeading(body) || titleCase(slug.split('/').pop());
		items.push({ label, slug });
	}
	items.sort((a, b) => a.slug.localeCompare(b.slug));
	return [{ label: source.label, items }];
}

// ---------------------------------------------------------------------------
// nix (podule metadata.json)
// ---------------------------------------------------------------------------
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

function capabilitiesPage(metadata) {
	const moduleLink = (n) => `[\`${n}\`](${href(`modules/${slugify(n)}`)})`;
	const contractLink = (c) => `[\`${c}\`](${href(`contracts/${slugify(c)}`)})`;
	const rows = metadata.contracts.map((c) => {
		const implementers = c.implementers.map(moduleLink);
		const consumers = metadata.modules.filter((m) => m.needs.includes(c.name)).map((m) => moduleLink(m.name));
		return `| ${contractLink(c.name)} | ${implementers.length ? implementers.join(', ') : '—'} | ${
			consumers.length ? consumers.join(', ') : '—'
		} |`;
	});
	return ['| Contract | Provided by | Needed by |', '| --- | --- | --- |', ...rows].join('\n');
}

function nixAdapter(source) {
	const metadataPath = statSync(source.path).isDirectory()
		? join(source.path, 'metadata.json')
		: source.path;
	const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
	// Shared catalog the module page widget imports to show contract options.
	writeFileSync(
		join(dataDir, 'catalog.json'),
		JSON.stringify({ contracts: Object.fromEntries(metadata.contracts.map((c) => [c.name, c.options])) }) + '\n',
	);
	const contractItems = [];
	for (const contract of metadata.contracts) {
		const implementers = contract.implementers.length
			? contract.implementers.map((n) => `- [\`${n}\`](${href(`modules/${slugify(n)}`)})`).join('\n')
			: '_None._';
		const imports = `import OptionList from '../../../components/OptionList.astro';`;
		const byRole = (role) => contract.options.filter((o) => (o.role || 'input') === role);
		const section = (title, options) =>
			options.length ? `## ${title}\n\n<OptionList options={${JSON.stringify(options)}} />` : '';
		const example = contract.example
			? `## Example\n\n\`\`\`nix\n${String(contract.example).trim()}\n\`\`\``
			: '';
		const body = [
			(contract.description || '').trim(),
			example,
			section('You set', byRole('input')),
			section('You set, or the provider fills it', byRole('both')),
			section('The provider writes', byRole('fact')),
			'## Provided by',
			'',
			implementers,
		]
			.filter(Boolean)
			.join('\n\n');
		writePage(
			`contracts/${slugify(contract.name)}.mdx`,
			frontmatter(contract.name, contract.description) + `${imports}\n\n${body}\n`,
		);
		contractItems.push({ label: contract.name, slug: `contracts/${slugify(contract.name)}` });
	}
	const moduleItems = [];
	for (const module of metadata.modules) {
		const widgets = [
			`<ContractOptions label="Provides" contracts={${JSON.stringify(module.implements)}} base={${JSON.stringify(base)}} />`,
			`<ContractOptions label="Needs" contracts={${JSON.stringify(module.needs)}} base={${JSON.stringify(base)}} />`,
		].join('\n');
		const external = module.external
			? 'This is an external provider: it registers as `impl.<contract>.<name>` and has no `apps` instance.\n'
			: '';
		const example = module.example
			? `## Cluster example\n\n\`\`\`nix\n${String(module.example).trim()}\n\`\`\``
			: '';
		const options = module.options.length
			? `## Instance options\n\n<OptionList options={${JSON.stringify(module.options)}} />`
			: '';
		const body = [(module.description || '').trim(), external, example, widgets, options]
			.filter(Boolean)
			.join('\n\n');
		const imports = `import ContractOptions from '../../../components/ContractOptions.astro';\nimport OptionList from '../../../components/OptionList.astro';`;
		writePage(
			`modules/${slugify(module.name)}.mdx`,
			frontmatter(module.name, module.description) + `${imports}\n\n${body}\n`,
		);
		moduleItems.push({ label: module.name, slug: `modules/${slugify(module.name)}` });
	}
	const providers = metadata.kernel.providers.map(optionBlock).join('\n');
	const secretRef = metadata.kernel.secretRef
		.map((o) => `### \`${o.name}\`\n\n${(o.description || '').trim()}\n\n**Type:** \`${o.type}\`\n`)
		.join('\n');
	const kernelBody = [
		'The cluster kernel: providers and secretRef.',
		'## `providers`',
		'',
		providers,
		'## `secretRef`',
		'',
		'A reference to one key in a Kubernetes Secret. Contracts carry `secretRef` values, never secret values.',
		'',
		secretRef,
	].join('\n');
	writePage('kernel.md', frontmatter('Kernel', 'The cluster kernel: providers and secretRef.') + kernelBody);
	writePage(
		'capabilities.md',
		frontmatter('Capabilities', 'Every contract with the modules that provide it and need it.') +
			'Every contract, the modules that **provide** it (can be bound as it), and the modules that **need** it. A dash means none in this catalog.\n\n' +
			capabilitiesPage(metadata) +
			'\n',
	);
	return [
		{
			label: source.label,
			items: [
				{ label: 'Capabilities', slug: 'capabilities' },
				{ label: 'Contracts', items: contractItems },
				{ label: 'Modules', items: moduleItems },
				{ label: 'Kernel', slug: 'kernel' },
			],
		},
	];
}

// ---------------------------------------------------------------------------
// cli (structured clap JSON)
// ---------------------------------------------------------------------------
function cliOptionRow(option) {
	const flags = [option.short, option.long].filter(Boolean).join(', ');
	const value = option.takesValue === false ? '' : `\`${option.valueName || 'VALUE'}\``;
	return `| \`${flags}\` | ${value} | ${(option.help || '').trim()}${option.default ? ` Default \`${option.default}\`.` : ''}${option.possibleValues?.length ? ` One of ${option.possibleValues.map((v) => `\`${v}\``).join(', ')}.` : ''} |`;
}

function cliArgRow(arg) {
	return `| \`${arg.name}\` | ${arg.required ? 'yes' : 'no'} | ${(arg.help || '').trim()} |`;
}

function cliAdapter(source) {
	const tool = JSON.parse(readFileSync(source.path, 'utf8'));
	const items = [];

	// Root command page, then recurse. `slugParts` tracks URLs, `display` labels.
	function emit(command, slugParts, display) {
		const slug = slugParts.join('/') || 'index';
		const item = { label: display.join(' ') || command.name, slug: `cli/${slug}` };
		const body = [(command.about || '').trim()];
		if (command.usage) body.push(`\`\`\`console\n$ ${command.usage}\n\`\`\``);
		if (command.args?.length) {
			body.push(`## Arguments\n\n| Name | Required | Description |\n| --- | --- | --- |\n${command.args.map(cliArgRow).join('\n')}`);
		}
		if (command.options?.length) {
			body.push(
				`## Options\n\n| Flag | Value | Description |\n| --- | --- | --- |\n${command.options.map(cliOptionRow).join('\n')}`,
			);
		}
		if (command.env?.length) {
			body.push(`## Environment\n\n${command.env.map((e) => `- \`${e.name}\`: ${(e.help || '').trim()}`).join('\n')}`);
		}
		if (command.examples?.length) {
			body.push(
				`## Examples\n\n${command.examples
					.map((x) => `${(x.description || '').trim()}\n\n\`\`\`console\n$ ${x.code}\n\`\`\``)
					.join('\n\n')}`,
			);
		}
		const children = command.subcommands || command.commands || [];
		if (children.length) {
			const links = children
				.map((c) => `- [\`${c.name}\`](${href(`cli/${[...slugParts, slugify(c.name)].join('/')}`)})`)
				.join('\n');
			body.push(`## Commands\n\n${links}`);
		}
		writePage(`cli/${slug}.md`, frontmatter(display.join(' ') || command.name, command.about) + body.filter(Boolean).join('\n\n'));
		if (children.length) item.items = children.map((c) => emit(c, [...slugParts, slugify(c.name)], [...display, c.name]));
		items.push(item);
		return item;
	}
	// The root command is the CLI itself; its subcommands are the pages.
	const rootChildren = tool.commands || tool.subcommands || [];
	if (rootChildren.length) {
		writePage('cli/index.md', frontmatter(tool.name, tool.about) + [(tool.about || '').trim(), `\`\`\`console\n$ ${tool.usage || tool.name}\n\`\`\``, rootChildren.length ? `## Commands\n\n${rootChildren.map((c) => `- [\`${c.name}\`](${href(`cli/${slugify(c.name)}`)})`).join('\n')}` : ''].filter(Boolean).join('\n\n'));
		const rootItems = rootChildren.map((c) => emit(c, [slugify(c.name)], [tool.name, c.name]));
		return [{ label: source.label, items: rootItems }];
	}
	writePage('cli/index.md', frontmatter(tool.name, tool.about) + [(tool.about || '').trim(), tool.usage ? `\`\`\`console\n$ ${tool.usage}\n\`\`\`` : ''].filter(Boolean).join('\n\n'));
	return [{ label: source.label, items: [{ label: tool.name, slug: 'cli' }] }];
}

// ---------------------------------------------------------------------------
const ADAPTERS = { markdown: markdownAdapter, nix: nixAdapter, cli: cliAdapter };

const sidebar = [];
for (const source of manifest.sources) {
	const adapter = ADAPTERS[source.format];
	if (!adapter) throw new Error(`preach: unknown source format '${source.format}'`);
	sidebar.push(...adapter(source));
}

// Home page: a splash hero and link cards, one per source group.
const title = manifest.title || 'Docs';
const description = manifest.description || '';
const groups = sidebar.filter((g) => g.label !== 'Overview');

const firstSlug = (group) => {
	const stack = [...(group.items || [])];
	while (stack.length) {
		const item = stack.shift();
		if (item.slug) return item.slug;
		if (item.items) stack.unshift(...item.items);
	}
	return null;
};
const allSlugs = new Set();
const collectSlugs = (items) => {
	for (const item of items || []) {
		if (item.slug) allSlugs.add(item.slug);
		if (item.items) collectSlugs(item.items);
	}
};
for (const group of groups) collectSlugs(group.items);

const knownCards = {
	'getting-started': ['Get started', 'Install the example cluster and render a manifest.'],
	'contracts-needs-providers': ['Concepts', 'Why contracts, needs, and providers exist.'],
	capabilities: ['Reference', 'Contracts, modules, kernel, and the capabilities matrix.'],
};
const cards = groups
	.map((group) => {
		const slug = firstSlug(group);
		if (!slug) return null;
		const [cardTitle, cardDescription] = knownCards[slug] || [group.label, `Browse ${group.label}.`];
		return `\t<LinkCard title=${JSON.stringify(cardTitle)} href=${JSON.stringify(href(slug))} description=${JSON.stringify(cardDescription)} />`;
	})
	.filter(Boolean);

const heroActions = [];
if (allSlugs.has('getting-started')) {
	heroActions.push(`    - text: Get started\n      link: ${href('getting-started')}\n      icon: right-arrow`);
}
if (allSlugs.has('capabilities')) {
	heroActions.push(`    - text: Reference\n      link: ${href('capabilities')}\n      variant: minimal`);
}

const home = ['---', `title: ${JSON.stringify(title)}`];
if (description) home.push(`description: ${JSON.stringify(description)}`);
home.push('template: splash');
if (description || heroActions.length) {
	home.push('hero:');
	if (description) home.push(`  tagline: ${JSON.stringify(description)}`);
	if (heroActions.length) home.push('  actions:', ...heroActions);
}
home.push('---', '', `import { CardGrid, LinkCard } from '@astrojs/starlight/components';`, '', '<CardGrid>', ...cards, '</CardGrid>', '');
writePage('index.mdx', home.join('\n'));
sidebar.unshift({ label: 'Overview', items: [{ label: 'Overview', link: '/' }] });

const sourcePages = walk(contentDir).map((file) => relative(contentDir, file));
writeFileSync(
	join(generatedDir, 'manifest.json'),
	JSON.stringify({ ...manifest, base, pages: sourcePages.map((p) => p.replace(/\.(md|mdx)$/, '').split(sep).join('/')) }, null, 2) + '\n',
);
writeFileSync(join(generatedDir, 'sidebar.json'), JSON.stringify(sidebar, null, 2) + '\n');
console.log(`preach: ${manifest.sources.length} source(s), ${sourcePages.length} page(s)`);
