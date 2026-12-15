// End-to-end test: only temporary content and an isolated, never-served output.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFrontmatter } from '../src/data/frontmatter.mjs';
import { historicalPublications } from '../src/data/publication-state.mjs';
import { formatDate } from '../src/data/publication-dates.mjs';
import { mechanisms } from '../src/data/taxonomy.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = await mkdtemp(join(tmpdir(), 'encreux-build-test-'));
const token = 'test-publication-' + randomUUID();
const created = [];
const baseline = new Map();
for (const path of Object.keys(historicalPublications)) baseline.set(path, await readFile(join(root, 'src/content', path + '.md'), 'utf8'));
function run(args, expected = 0) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 180000 });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stdout + '\n' + result.stderr);
  return result.stdout;
}
async function build() {
  run(['node_modules/astro/bin/astro.mjs', 'build', '--outDir', out]);
  const files = (await readdir(out, { recursive: true })).filter(p => p.endsWith('.html'));
  const pages = new Map(await Promise.all(files.map(async p => [p.replaceAll('\\', '/'), await readFile(join(out, p), 'utf8')])));
  const index = await readFile(join(out, 'sitemap-index.xml'), 'utf8');
  assert.ok(index.includes('<loc>https://www.encreux.fr/sitemap-0.xml</loc>'));
  const xml = await readFile(join(out, 'sitemap-0.xml'), 'utf8');
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  assert.equal(new Set(urls).size, urls.length, 'Duplicate sitemap URL');
  const canonicals = [...pages.values()].flatMap(html => {
    if (/<meta\b[^>]*name="(?:robots|googlebot)"[^>]*content="[^"]*noindex/i.test(html)) return [];
    return [...html.matchAll(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/g)].map(match => match[1]);
  });
  assert.deepEqual([...urls].sort(), [...canonicals].sort(), 'Sitemap must match public canonical pages');
  assert.ok(urls.every(url => new URL(url).origin === 'https://www.encreux.fr'));
  assert.ok(!urls.some(url => url.includes('/appareil-documentaire')));
  for (const route of ['/dossiers/blast/', '/dossiers/akira/', '/notes/le-temps-des-cerises/']) {
    assert.ok(urls.includes('https://www.encreux.fr' + route), 'Missing published URL: ' + route);
  }
  assert.equal(await readFile(join(out, 'robots.txt'), 'utf8'), 'User-agent: *\nAllow: /\n\nSitemap: https://www.encreux.fr/sitemap-index.xml\n');
  return pages;
}
try {
  const baselinePages = await build();
  const publications = [
    'notes/tapisserie-de-bayeux', 'dossiers/lire-sans-ouvrir', 'notes/street-fighter-ii',
    'notes/the-thing', 'dossiers/blast', 'dossiers/akira', 'notes/le-temps-des-cerises',
  ];
  for (const [index, path] of publications.entries()) {
    const html = baselinePages.get(path + '/index.html');
    assert.ok(html, path);
    const number = String(index + 1).padStart(3, '0');
    assert.ok(html.includes(`<span>${number}</span>`), path);
    assert.equal(html.match(/<h2 id="verification-title"/g)?.length, 1, path);
    const sources = html.match(/<div class="verification-content">([\s\S]*?)<\/aside>/)?.[1];
    assert.ok(sources, path);
    assert.doesNotMatch(sources, /<h[12]\b/i, path);
    assert.match(sources, /<h3\b/i, path);
  }
  const akira = baselinePages.get('dossiers/akira/index.html');
  const warning = akira.indexOf('Avertissement');
  assert.ok(warning > 0);
  assert.doesNotMatch(akira.slice(0, warning), /enfant vivant|restes|fragments humains/i);
  assert.match(baselinePages.get('dossiers/lire-sans-ouvrir/index.html'),
    /<title>Les papyrus d’Herculanum — Lire sans ouvrir \| EN CREUX<\/title>/);
  assert.ok(baselinePages.get('notes/tapisserie-de-bayeux/index.html').includes('datetime="2026-12-15"'));
  for (const [collection, suffix, status] of [['notes', 'note', 'status: draft\n'], ['dossiers', 'dossier', 'status: draft\n'], ['notes', 'implicit', ''], ['notes', 'alias', 'slug: street-fighter-ii\npublishDate: 2026-09-23\n']]) {
    const id = token + '-' + suffix;
    const file = join(root, 'src/content', collection, id + '.md');
    const extra = collection === 'dossiers' ? 'subtitle: Test\ncardDescription: Test\n' : '';
    const families = suffix === 'note' ? 'signification-involontaire, decontextualisation' : 'signification-involontaire';
    const source = `---\n${status}title: ${id}\nepisodeNumber: "999"\ndescription: ${id}\nthemes: [jeu-video]\nmechanisms: [${families}]\nmechanismAngle: "Angle temporaire de test"\n${extra}---\n\n${id}\n`;
    await writeFile(file, source, { flag: 'wx' });
    created.push(file);
  }
  let pages = await build();
  assert.equal(pages.size, baselinePages.size);
  assert.ok([...pages.values()].every(html => !html.includes(token)), 'Draft leaked into public HTML');
  const active = Object.keys(mechanisms).filter(id => baselinePages.has(`mecanismes/${id}/index.html`));
  for (const id of Object.keys(mechanisms)) {
    assert.equal(pages.has(`mecanismes/${id}/index.html`), active.includes(id));
    assert.equal(pages.get('mecanismes/index.html').includes(`/mecanismes/${id}/`), active.includes(id));
  }
  const redirects = (await readFile(join(out, '_redirects'), 'utf8')).split(/\r?\n/).filter(line => line && !line.startsWith('#'));
  assert.equal(redirects.length, 8);
  for (const slash of ['', '/']) {
    assert.ok(redirects.includes(`/notes/tapisserie-de-bayeux/appareil-documentaire${slash} /notes/tapisserie-de-bayeux/#verification-title 301`));
  }
  const expectedRedirects = { 'appropriation-reecriture': 'histoire-sedimentation', 'revelation-technique': 'trace-indice', 'effets-imprevus': 'signification-involontaire' };
  for (const [oldId, newId] of Object.entries(expectedRedirects)) {
    assert.ok(!pages.has(`mecanismes/${oldId}/index.html`));
    for (const slash of ['', '/']) assert.ok(redirects.includes(`/mecanismes/${oldId}${slash} /mecanismes/${newId}/ 301`));
    assert.ok([...pages.values()].every(html => !html.includes(`/mecanismes/${oldId}/`)));
    assert.ok(pages.has(`mecanismes/${newId}/index.html`));
  }
  assert.ok(!pages.get('index.html').includes('discovery-grid'));
  console.log(`OK : brouillons explicites et implicites absents des ${pages.size} pages et routes.`);
  const stamps = new Map();
  for (const type of ['note', 'dossier']) {
    const id = token + '-' + type;
    const file = created[type === 'note' ? 0 : 1];
    const before = await readFile(file, 'utf8');
    run(['scripts/publish.mjs', '--type', type, '--id', id, '--check']);
    assert.equal(await readFile(file, 'utf8'), before);
    run(['scripts/publish.mjs', '--type', type, '--id', id], 1);
    const earliest = Date.now();
    run(['scripts/publish.mjs', '--type', type, '--id', id, '--validated']);
    const source = await readFile(file, 'utf8');
    const data = readFrontmatter(source).data;
    assert.match(data.publishDate, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    assert.ok(Date.parse(data.publishDate) >= earliest - 1000 && Date.parse(data.publishDate) <= Date.now());
    assert.equal(data.updatedDate, undefined);
    run(['scripts/publish.mjs', '--type', type, '--id', id, '--validated'], 1);
    stamps.set(file, source);
  }
  // An explicit significant correction, independent from publication and builds.
  const noteFile = created[0];
  const noteStamp = readFrontmatter(stamps.get(noteFile)).data.publishDate;
  const corrected = stamps.get(noteFile).replace('status: published', `updatedDate: "${noteStamp}"\nstatus: published`);
  await writeFile(noteFile, corrected);
  stamps.set(noteFile, corrected);
  for (let pass = 0; pass < 2; pass++) {
    pages = await build();
    assert.equal(pages.size, baselinePages.size + 3);
    assert.ok(pages.get('mecanismes/index.html').includes('/mecanismes/decontextualisation/'));
    assert.ok(pages.get('mecanismes/decontextualisation/index.html').includes(token + '-note'));
    assert.ok(!pages.get('mecanismes/decontextualisation/index.html').includes(token + '-dossier'));
    for (const [file, source] of stamps) {
      assert.equal(await readFile(file, 'utf8'), source, 'Build changed the persisted timestamp');
      const data = readFrontmatter(source).data;
      const type = file.includes(sep + 'notes' + sep) ? 'notes' : 'dossiers';
      const id = token + (type === 'notes' ? '-note' : '-dossier');
      const html = pages.get(`${type}/${id}/index.html`);
      assert.ok(html?.includes(`datetime="${data.publishDate}"`));
      assert.ok(html.includes(formatDate(data.publishDate)));
      if (type === 'notes') assert.ok(html.includes('Mis à jour le'));
      else assert.ok(!html.includes('Deux mille ans après l’éruption'));
      for (const route of ['index.html', type + '/index.html', 'themes/jeu-video/index.html', 'mecanismes/signification-involontaire/index.html']) assert.ok(pages.get(route).includes(id));
    }
    assert.ok([...pages.values()].every(html => !html.includes(token + '-implicit')));
  }
  for (const [path, source] of baseline) {
    assert.equal(await readFile(join(root, 'src/content', path + '.md'), 'utf8'), source);
    assert.equal(readFrontmatter(source).data.publishDate, historicalPublications[path]);
  }
  console.log('OK : Note et Dossier publiés par la CLI, refus de répétition, dates persistées après deux builds, updatedDate visible, historique intact.');
} finally {
  for (const file of created) await unlink(file);
  assert.ok(resolve(out).startsWith(resolve(tmpdir()) + sep));
  assert.ok(out.includes('encreux-build-test-'));
  await rm(out, { recursive: true, force: true });
}
