// Export the built page for offline design reviews. No server or CDN required.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const content = path => readFileSync('dist' + path, 'utf8');
const embed = (path, mime) => 'data:' + mime + ';base64,' + readFileSync('dist' + path).toString('base64');
const notices = ['public/fonts/OFL.txt', 'node_modules/lucide-react/LICENSE']
  .map(path => readFileSync(path,'utf8')).join('\n');

mkdirSync('showcase', {recursive: true});
for (const [source, output] of [['/index.html','Synkaeon.html'], ['/downloads/index.html','Downloads.html']]) {
  const page = content(source)
    .replace(/<link rel="preload"[^>]*>/g, '')
    .replace(/<link rel="(?:manifest|apple-touch-icon)"[^>]*>/g, '')
    .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, href) => '<style>' + content(href) + '</style>')
    .replaceAll('/icon.svg', embed('/icon.svg', 'image/svg+xml'))
    .replace(/\s+srcSet="[^"]*"/gi, '')
    .replace(/\/(?:_astro|fonts)\/[\w.-]+\.woff2/g, path => embed(path, 'font/woff2'))
    .replace(/\/_astro\/[\w.-]+\.webp/g, path => embed(path, 'image/webp'))
    .replaceAll('href="/downloads/', 'href="Downloads.html')
    .replace(/href="\/(?=#|")/g, 'href="Synkaeon.html');
  if (/\/(?:_astro|fonts)\//.test(page)) throw Error(output + ' still needs external assets.');
  writeFileSync('showcase/' + output, page + '\n<!--\n' + notices.replaceAll('--', '- -') + '\n-->\n');
}
