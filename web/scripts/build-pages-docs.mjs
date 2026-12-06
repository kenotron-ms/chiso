import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { posix as path } from 'node:path';
import { Marked } from 'marked';

const root = new URL('../../', import.meta.url);
const repository = 'https://github.com/kenotron-ms/chiso';
const website = 'https://chiso.ai';
const groups = [
  ['Get started', [
    ['README.md', 'index.html', 'Overview'],
    ['installation.md', 'installation.html', 'Set up Chiso'],
    ['first-chat.md', 'first-chat.html', 'Start your first chat'],
    ['create-a-file.html', 'create-a-file.html', 'Create and open a file'],
  ]],
  ['Work with agents', [
    ['chats.md', 'chats.html', 'Work in chats'],
    ['goals.md', 'goals.html', 'Set a goal'],
    ['work.md', 'work.html', 'Delegate and review work'],
    ['linked-work.md', 'linked-work.html', 'Break down a project'],
  ]],
  ['Use more tools', [
    ['browser.md', 'browser.html', 'Mac browser automation'],
    ['jobs.md', 'jobs.html', 'Schedule jobs'],
    ['terminal.md', 'terminal.html', 'Use the terminal'],
  ]],
  ['Make it yours', [
    ['appearance.md', 'appearance.html', 'Change appearance'],
    ['remote-projects.md', 'remote-projects.html', 'Use another screen or host'],
  ]],
];
const entries = groups.flatMap(([, items]) => items);
const pages = new Map(entries.map(([source, output]) => ['docs/user/' + source, 'docs/' + output]));
const images = new Map([
  ['docs/marketing/work-digest.png', 'assets/work-digest.png'],
  ['site/assets/workspace-phone.webp', 'assets/workspace-phone.webp'],
]);
const escape = value => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const href = output => output === 'index.html' ? './' : output;

await mkdir(new URL('pages-dist/docs/', root), { recursive: true });

for (const [file, output, label] of entries) {
  const source = 'docs/user/' + file;
  const content = await readFile(new URL(source, root), 'utf8');
  const isHtml = file.endsWith('.html');
  const title = isHtml ? content.match(/<h1>([^<]+)<\/h1>/)?.[1] : content.match(/^# (.+)$/m)?.[1];
  if (!title || /[<>&"]/.test(title)) throw new Error(`Expected a plain-text title in ${source}`);

  const headings = [];
  const parser = new Marked({
    renderer: {
      heading(token) {
        if (token.depth !== 2) return false;
        const id = token.text.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().replace(/ +/g, '-');
        headings.push([id, token.text]);
        return `<h2 id="${id}">${this.parser.parseInline(token.tokens)}</h2>`;
      },
      image(token) {
        const asset = images.get(path.join('docs/user', token.href));
        if (asset) token.href = '../' + asset;
        return false;
      },
      link(token) {
        if (!/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(token.href)) {
          const [pathname, fragment = ''] = token.href.split(/(?=#)/, 2);
          const target = path.join('docs/user', pathname);
          const published = pages.get(target);
          const kind = pathname.endsWith('/') ? 'tree' : 'blob';
          token.href = (published
            ? href(path.basename(published))
            : `${repository}/${kind}/main/${target}`) + fragment;
        }
        return false;
      },
    },
  });
  let body;
  if (isHtml) {
    body = content.match(/<main>([\s\S]*?)<\/main>/)?.[1];
    if (!body) throw new Error(`Missing guide content in ${source}`);
    for (const [, id, heading] of body.matchAll(/<section id="([^"]+)"><h2><span>\d+<\/span>([^<]+)/g)) {
      headings.push([id, heading]);
    }
  } else {
    body = parser.parse(content);
  }
  const sidebar = groups.map(([name, items]) => `<section><h2>${name}</h2><ul>${items.map(([, target, text]) =>
    `<li><a href="${href(target)}"${target === output ? ' aria-current="page"' : ''}>${text}</a></li>`).join('')}</ul></section>`).join('');
  const outline = headings.length ? `<nav class="docs-outline" aria-label="On this page"><h2>On this page</h2><ul>${headings.map(([id, text]) =>
    `<li><a href="#${id}">${escape(text)}</a></li>`).join('')}</ul></nav>` : '';
  const index = entries.findIndex(([, target]) => target === output);
  const previous = entries[index - 1];
  const next = entries[index + 1];
  const pageLink = (entry, direction) => entry
    ? `<a href="${href(entry[1])}"><small>${direction}</small>${entry[2]}</a>` : '';

  await writeFile(new URL('pages-dist/docs/' + output, root), `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} | Chiso</title>
  <link rel="canonical" href="${website}/docs/${output === 'index.html' ? '' : output}">
  <link rel="icon" href="../assets/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="../styles.css">
  <link rel="stylesheet" href="../assets/docs.css">
  <script src="../assets/docs.js" defer></script>
</head>
<body class="guide-site">
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header docs-header">
    <a class="brand" href="../"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>chiso</a>
    <a class="docs-home" href="./">User guide</a>
  </header>
  <div class="guide-layout">
    <aside class="guide-sidebar">
      <details open>
        <summary>Browse guides <span>${label}</span></summary>
        <nav aria-label="User guide">${sidebar}</nav>
      </details>
    </aside>
    <main class="docs-content guide-article" id="main">
${body}
      <nav class="guide-neighbors" aria-label="Previous and next guide">${pageLink(previous, 'Previous')}${pageLink(next, 'Next')}</nav>
    </main>
    ${outline}
  </div>
</body>
</html>
`);
}
