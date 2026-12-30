import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preview } from 'astro';
import { chromium } from 'playwright-core';
import { checkDownloads } from './downloads.mjs';

const server = await preview({ server: { port: 4581, host: '127.0.0.1' } });
let browser;
const issues = [];
const audit = async (page, name) => {
  // Measure final text contrast, not a partially transparent dialog frame.
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map(animation => animation.finished)));
  if (!await page.evaluate(() => !!window.axe)) {
    await page.addScriptTag({path: fileURLToPath(import.meta.resolve('axe-core'))});
  }
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    });
    return result.violations.map(v => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]);
  });
  issues.push(...violations.map(v => [name, ...v]));
};

async function waitForSection(page, hash) {
  await page.waitForFunction(hash => {
    const section = document.querySelector(hash);
    const top = section.getBoundingClientRect().top;
    const margin = parseFloat(getComputedStyle(section).scrollMarginTop);
    const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight;
    return location.hash === hash && (Math.abs(top - margin) <= .5 || (atEnd && top < innerHeight));
  }, hash).catch(async error => {
    const position = await page.evaluate(hash => ({
      fragment: location.hash, scrollY, top: document.querySelector(hash).getBoundingClientRect().top,
    }), hash);
    throw new Error(`Navigation to ${hash} did not settle: ${JSON.stringify(position)}`, { cause: error });
  });
  // Don't interrupt the last frame with Playwright's automatic scroll to the next link.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

const geometry = locator => locator.evaluate(el => {
  const { x, y, width, height } = el.getBoundingClientRect();
  return { x, y, width, height, scrollY };
});

async function checkStableHover(locator) {
  await locator.hover();
  const effects = await locator.evaluate(el => el.getAnimations({subtree: true})
    .map(animation => animation.transitionProperty ?? animation.animationName)
    .filter(property => !['color', 'background-color', 'border-color'].includes(property)));
  assert.deepEqual(effects, [], 'Hover should only animate colors on ' + locator);
}

try {
  // Headless Chrome normally hides the scrollbar, masking scroll-lock layout shifts.
  browser = await chromium.launch({
    channel: process.env.CHROME_PATH ? undefined : (process.env.CHROME_CHANNEL || 'chrome'),
    executablePath: process.env.CHROME_PATH,
    ignoreDefaultArgs: ['--hide-scrollbars'],
  });
  const page = await browser.newPage({ viewport: {width: 1366, height: 768}, colorScheme: 'dark' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', err => issues.push(err.message));
  page.on('response', res => { if (res.status() >= 400) issues.push([res.status(), res.url()]); });
  const url = server.urls?.local[0] ?? 'http://127.0.0.1:' + server.port;
  await page.goto(url, { waitUntil: 'networkidle' });
  assert.equal(await page.locator('link[rel=manifest]').getAttribute('href'), '/site.webmanifest');
  assert.equal((await (await page.request.get(url + '/site.webmanifest')).json()).name, 'Synkaeon');
  assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), 'https://synkaeon.github.io/');
  assert.equal(await page.locator('meta[property="og:url"]').getAttribute('content'), 'https://synkaeon.github.io/');
  assert.equal(await page.locator('meta[property="og:image"]').getAttribute('content'), 'https://synkaeon.github.io/social.png');
  assert.match(await page.locator('#headline').evaluate(el => getComputedStyle(el).fontFamily),
    /^Lexend, sans-serif$/);
  const footprint = await page.evaluate(() => {
    const entries = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
      .filter(entry => new URL(entry.name).origin === location.origin);
    return {
      decodedBytes: entries.reduce((sum, entry) => sum + entry.decodedBodySize, 0),
      inlineJS: [...document.scripts].reduce((sum, el) => sum + el.textContent.length, 0),
      externalJS: entries.filter(e => e.initiatorType === 'script' || new URL(e.name).pathname.endsWith('.js')).length,
    };
  });
  console.log('Initial production page', footprint);
  assert.equal(footprint.externalJS, 0);
  assert.ok(footprint.inlineJS < 5000);
  assert.ok(await page.locator('.scene .wallpaper').evaluate(img => img.naturalWidth > 0));
  await page.waitForSelector('html[data-mode=dark]');
  await audit(page, 'dark');
  await page.emulateMedia({colorScheme: 'light'});
  await page.waitForSelector('html[data-mode=light]');
  await page.emulateMedia({colorScheme: 'dark'});
  await page.waitForSelector('html[data-mode=dark]');
  await page.click('.mode-button');
  // An old accent preference must not override the fixed violet theme.
  await page.evaluate(() => localStorage.setItem('synk:color', 'Mint'));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('html[data-mode=light]');
  assert.equal(await page.locator('meta[name=theme-color]').first().getAttribute('content'),
    await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor));
  assert.equal(await page.locator('.swatches, [aria-label="Accent color"]').count(), 0);
  assert.equal(await page.locator('h1 em').evaluate(el => getComputedStyle(el).color), 'rgb(84, 62, 177)');
  const download = page.getByRole('link', { name: 'Download for your device', exact: true });
  assert.equal(await page.locator('.hero a').count(), 1);
  assert.equal(await page.locator('nav [aria-current="page"]').innerText(), 'Home');
  assert.match(await download.evaluate(el => getComputedStyle(el).transitionProperty), /background-color/);
  for (const control of [download, page.locator('.feature.gallery'), page.locator('.back-top'), page.locator('.github')]) {
    await checkStableHover(control);
  }
  await page.click('.community summary');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.community[open]').count(), 0);
  await page.click('nav a[href="#screenshots"]');
  await waitForSection(page, '#screenshots');
  assert.equal(await page.locator('#screens-title').innerText(), 'Gallery');
  assert.equal(await page.locator('.feature.gallery h2').innerText(), 'Gallery');
  const shots = page.locator('.screens a');
  assert.equal(await shots.count(), 6);
  await page.click('.gallery-controls button:last-child');
  await page.waitForFunction(() => {
    const strip = document.querySelector('.screens');
    return strip.scrollLeft >= strip.children[1].offsetLeft - strip.children[0].offsetLeft - 1;
  });
  await page.click('.gallery-controls button:first-child');
  await page.waitForSelector('.gallery-controls button:first-child:disabled');
  await audit(page, 'light');
  await shots.first().focus();
  await page.keyboard.press('Enter');
  const viewer = page.locator('#screen-viewer');
  await viewer.waitFor();
  await audit(page, 'gallery viewer');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await viewer.locator('.viewer-bar span').textContent(), 'Notifications');
  for (let i = 0; i < await shots.count(); i++) {
    await page.keyboard.press('ArrowRight');
    const image = viewer.locator('img');
    await image.evaluate(img => img.decode());
    assert.equal(await image.getAttribute('src'), await shots.nth(i).getAttribute('href'));
    assert.ok(await image.getAttribute('alt'));
  }
  await page.keyboard.press('Escape');
  await viewer.waitFor({state:'hidden'});
  assert.ok(await shots.first().evaluate(el => el === document.activeElement));
  await audit(page, 'light');
  for (let visit = 0; visit < 2; visit++) {
    await page.click('.feature.android');
    await waitForSection(page, '#development');
    assert.equal(await page.locator('dialog[open]').count(), 0);
  }
  await page.click('nav a[href="#devices"]');
  await waitForSection(page, '#devices');
  for (const [code, name] of Object.entries({
    lyriq: 'Motorola Edge 40', marble: 'POCO F5', mona: 'Moto G Stylus (2025)', mumba: 'Moto G57 Power',
    munch: 'POCO F4', myron: 'POCO F8 Ultra', S666LN: 'itel RS4',
  })) {
    assert.equal(await page.locator('#'+code+'-title').textContent(), name);
    assert.equal(await page.locator('#'+code+' .btn').getAttribute('href'), '/downloads/#'+code);
  }
  assert.equal(await page.locator('#myron .alias').textContent(), 'REDMI K90 Pro Max');
  for (const code of ['raphael', 'venus']) {
    assert.equal(await page.locator('#'+code+' .device-source').getAttribute('href'),
      'https://github.com/Synkaeon-Devices/device_xiaomi_'+code);
  }
  assert.equal(await page.locator('#marble .device-source').getAttribute('href'),
    'https://github.com/Synkaeon-Devices/device_xiaomi_marble');
  for (const id of ['marble','raphael','venus']) {
    const row = page.locator('[data-dialog='+id+']');
    await checkStableHover(row);
    // Hover may scroll the row into view; the baseline must not punish that.
    const before = await geometry(row);
    await page.mouse.down();
    await row.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    assert.deepEqual(await geometry(row), before);
    await page.mouse.up();
    const dialog = page.locator('dialog[open]');
    assert.equal(await dialog.getAttribute('id'), id);
    if (id !== 'marble') {
      assert.match(await dialog.innerText(), /No official build/);
      assert.equal(await dialog.locator('a[href*="/downloads/"]').count(), 0);
    }
    assert.deepEqual(await geometry(row), before);
    if (id === 'marble') await dialog.locator('button').click();
    else if (id === 'raphael') await page.mouse.click(10, 10);
    else await page.keyboard.press('Escape');
    await page.locator('dialog#'+id).waitFor({state: 'hidden'});
    assert.deepEqual(await geometry(row), before);
  }

  for (const width of [1920, 1440, 1280, 1024, 900, 841, 840, 768, 620, 412, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const ok = await page.evaluate(() => {
      const action = document.querySelector('.hero-download');
      const label = document.createRange();
      label.selectNodeContents(action.lastChild);
      const header = document.querySelector('.site-head');
      const galleryHead = document.querySelector('.gallery-head');
      const headline = document.querySelector('#headline');
      const lines = Math.round(headline.offsetHeight / parseFloat(getComputedStyle(headline).lineHeight));
      return document.body.scrollWidth <= innerWidth && galleryHead.scrollWidth <= galleryHead.clientWidth + 1
        && header.scrollWidth <= header.clientWidth + 1
        && action.scrollWidth <= action.clientWidth + 1 && label.getClientRects().length === 1 && lines === 2;
    });
    if (!ok) issues.push(['Overflow or unexpected button or headline wrapping', width]);
  }
  await page.focus('.menu-toggle');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('nav a:focus').count(), 1);
  await page.click('.community summary');
  await page.setViewportSize({width: 1024, height: 800});
  await page.waitForSelector('.menu-toggle[aria-expanded=false]', {state: 'attached'});
  assert.equal(await page.locator('.community[open]').count(), 0);
  await page.setViewportSize({width: 320, height: 800});
  assert.equal(await page.locator('nav').isVisible(), false);
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'hidden');
  await page.click('.menu-toggle');
  await page.click('nav a[href="#devices"]');
  assert.equal(await page.locator('nav').isVisible(), false);
  await waitForSection(page, '#devices');
  await page.click('[data-dialog=marble]');
  await audit(page, 'mobile dialog');
  await page.click('#marble button');

  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await client.send('Emulation.setHardwareConcurrencyOverride', { hardwareConcurrency: 2 });
  await page.setViewportSize({width: 1280, height: 720});
  await page.goto(url, { waitUntil: 'networkidle' });
  assert.equal(await page.locator('html.effects').count(), 0);
  await page.click('.mode-button');
  await page.waitForSelector('html[data-mode=dark]');
  await page.locator('h1 em').evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  assert.equal(await page.locator('h1 em').evaluate(el => getComputedStyle(el).color), 'rgb(191, 177, 255)');
  await page.click('nav a[href="#devices"]');
  await waitForSection(page, '#devices');
  await page.click('[data-dialog=venus]');
  await page.waitForSelector('dialog#venus[open]');
  await page.keyboard.press('Escape');
  await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('html.effects').count(), 0);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
  assert.equal(await download.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  const phone = await browser.newPage({ viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, colorScheme: 'light' });
  phone.setDefaultTimeout(5000);
  phone.on('pageerror', error => issues.push(error.message));
  await phone.goto(url);
  await phone.evaluate(() => document.fonts.ready);
  await phone.waitForSelector('html[data-mode=light]');
  assert.equal(await phone.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'smooth');
  await phone.tap('.mode-button');
  await phone.reload();
  await phone.waitForSelector('html[data-mode=dark]');
  await phone.tap('.mode-button');
  assert.equal(await phone.evaluate(() => localStorage.getItem('synk:mode')), null);
  const heroPhones = phone.locator('.scene .phones');
  const visible = locator => locator.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return bounds.top >= 0 && bounds.bottom <= innerHeight && bounds.left >= 0 && bounds.right <= innerWidth;
  });
  assert.ok(await visible(heroPhones));
  await phone.tap('.menu-toggle');
  await phone.tap('.community summary');
  await phone.locator('.community-list').waitFor();
  assert.ok(await visible(phone.locator('.menu-toggle')));
  await phone.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Gallery' }).tap();
  await phone.locator('nav').waitFor({state: 'hidden'});
  await waitForSection(phone, '#screenshots');
  await phone.emulateMedia({ reducedMotion: 'reduce' });
  await phone.locator('.screens a').first().tap();
  await phone.tap('.viewer-nav button:last-child');
  assert.equal(await phone.locator('.viewer-bar span').textContent(), 'Home screen');
  assert.ok(await visible(phone.locator('#screen-viewer img')));
  await phone.setViewportSize({width: 768, height: 375});
  assert.ok(await visible(phone.locator('#screen-viewer img')));
  assert.ok(await phone.locator('#screen-viewer').evaluate(el => el.scrollHeight <= el.clientHeight));
  await phone.tap('.viewer-bar button');
  await phone.setViewportSize({width: 390, height: 844});
  assert.equal(await phone.evaluate(() => document.getAnimations().length), 0);
  await phone.tap('[data-dialog=raphael]');
  assert.ok(await visible(phone.locator('#raphael .device-source')));
  await phone.tap('#raphael button');
  const credit = phone.locator('.developer-credit').getByRole('link', { name: /\S/ }).first();
  assert.match(await credit.innerText(), /\S/);
  assert.equal(await credit.getAttribute('href'), 'https://delroy-pires.vercel.app/');
  await credit.scrollIntoViewIfNeeded();
  assert.ok(await visible(credit));
  await phone.tap('.back-top');
  assert.ok(await visible(phone.locator('.site-head')));
  await phone.setViewportSize({width: 720, height: 375});
  assert.ok(await visible(heroPhones));
  assert.ok(await visible(phone.locator('.hero-download')));
  await phone.close();
  await checkDownloads(browser, url, audit);
  execFileSync(process.execPath, ['scripts/showcase.mjs'], { stdio: 'pipe' });
  for (const file of ['Synkaeon.html', 'Downloads.html']) {
    const html = readFileSync('showcase/' + file, 'utf8');
    assert.ok(!/\/(?:_astro|fonts)\//.test(html), file + ' still needs external assets');
    assert.ok(!html.includes('site.webmanifest'), file + ' still links the web manifest');
    assert.ok(html.includes('The Lexend Project Authors'), file + ' is missing the Lexend licence');
  }
  assert.deepEqual(issues, []);
  console.log('Passed layout, keyboard, theme, device, accessibility and reduced-effects checks.');
} finally {
  await browser?.close();
  await server.stop();
}
