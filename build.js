// Zero-dependency static build: src/pages/*.html + src/layout.html -> dist/
// Each page starts with an HTML comment holding JSON: <!-- {"title":"…","description":"…","path":"/about/"} -->
const fs = require('fs');
const path = require('path');

const site = JSON.parse(fs.readFileSync('site.json', 'utf8'));
site.year = String(new Date().getFullYear());
site.phoneHref = site.phone.replace(/[^\d+]/g, '');
site.robots = site.indexable ? 'index,follow' : 'noindex,nofollow';

const fill = (html, vars) =>
  html.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key) => {
    if (!(key in vars)) throw new Error(`Unknown placeholder {{${key}}}`);
    return vars[key];
  });

// {{#if key}}…{{/if}} blocks drop out when the value is empty
const conditionals = (html, vars) =>
  html.replace(/\{\{#if (\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g, (m, key, body) => (vars[key] ? body : ''));

fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist', { recursive: true });
fs.cpSync('src/assets', 'dist/assets', { recursive: true });

const layout = fs.readFileSync('src/layout.html', 'utf8');

// Business details for Google (homepage only). Service-area business: city and region only, never a street address.
const businessJsonLd = JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'LocalBusiness',
  '@id': site.url + '/#business',
  name: site.name,
  legalName: site.legalName,
  description: 'In-home behavior and service dog training for reactive, aggressive and bite-history dogs, plus owner-trained service dog development.',
  url: site.url + '/',
  email: site.email,
  ...(site.phone ? { telephone: site.phone } : {}),
  image: site.url + '/assets/img/og.jpg',
  logo: site.url + '/assets/img/logo-horizontal.png',
  founder: { '@type': 'Person', name: 'Stevie Rossi' },
  address: { '@type': 'PostalAddress', addressLocality: 'Longmont', addressRegion: 'CO', addressCountry: 'US' },
  areaServed: site.areaServed.map((name) => ({ '@type': 'City', name })),
  ...(site.sameAs && site.sameAs.length ? { sameAs: site.sameAs } : {}),
});
const urls = [];

for (const file of fs.readdirSync('src/pages').filter((f) => f.endsWith('.html'))) {
  const raw = fs.readFileSync(path.join('src/pages', file), 'utf8');
  const match = raw.match(/^<!--\s*(\{[\s\S]*?\})\s*-->/);
  if (!match) throw new Error(`${file} is missing its front-matter comment`);
  const meta = JSON.parse(match[1]);
  const vars = { ...site, ...meta, canonical: site.url + meta.path };
  vars.jsonld = meta.path === '/' ? `<script type="application/ld+json">${businessJsonLd}</script>` : '';
  // Flatten nested settings (e.g. payLinks.eval6) so pages can use {{payLinks.eval6}}.
  for (const [k, v] of Object.entries(site)) {
    if (v && typeof v === 'object') for (const [k2, v2] of Object.entries(v)) vars[k + '.' + k2] = v2;
  }
  // "noindex": true in a page's front matter keeps it out of search engines and the sitemap.
  if (meta.noindex) vars.robots = 'noindex,nofollow';
  // {{> name}} pulls in src/partials/name.html (shared text such as the client agreement).
  const withPartials = raw.slice(match[0].length).replace(/\{\{>\s*([\w-]+)\s*\}\}/g, (m, name) =>
    fs.readFileSync(path.join('src/partials', name + '.html'), 'utf8'));
  vars.content = fill(conditionals(withPartials, vars), vars);
  for (const p of ['/', '/services/', '/the-7-keys/', '/about/', '/contact/']) {
    vars['nav:' + p] = p === meta.path ? ' aria-current="page"' : '';
  }
  const html = fill(conditionals(layout, vars), vars).replace(/\{\{\s*nav:([^\s}]+)\s*\}\}/g, (m, p) => vars['nav:' + p] || '');
  const out = path.join('dist', meta.path, 'index.html');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  if (!meta.noindex) urls.push(site.url + meta.path);
}

fs.writeFileSync('dist/robots.txt', site.indexable ? `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /client/\nSitemap: ${site.url}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n');
fs.writeFileSync(
  'dist/sitemap.xml',
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}\n</urlset>\n`
);
console.log(`Built ${fs.readdirSync("src/pages").filter((f) => f.endsWith(".html")).length} pages into dist/ (${urls.length} in the sitemap)`);
