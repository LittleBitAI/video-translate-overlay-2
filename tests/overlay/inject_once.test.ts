import { expect, onTestFinished, test } from 'vitest';
import { startPage } from '../../src/overlay/page';

test('repeated injection shares one subtitle cache and a stopped page can start again', async () => {
  const video = document.createElement('video');
  video.style.cssText = 'display:block;width:640px;height:360px';
  Object.defineProperty(video, 'duration', { value: 900 });
  document.body.append(video);
  onTestFinished(() => video.remove());
  const request = async () => ({ status: 404, body: {} });
  const first = startPage({ top: null, request });
  onTestFinished(() => first.stop());
  const second = startPage({ top: null, request });
  expect(second).toBe(first);
  await expect.poll(() => document.querySelectorAll('[data-vto=overlay]').length).toBe(1);
  first.stop();
  expect(document.querySelectorAll('[data-vto=overlay]')).toHaveLength(0);
  const third = startPage({ top: null, request });
  onTestFinished(() => third.stop());
  expect(third).not.toBe(first);
  await expect.poll(() => document.querySelectorAll('[data-vto=overlay]').length).toBe(1);
});

test('Android site replies resolve only their own requests without the companion channel', async () => {
  const posted: {id: number; cmd: string; args: {report: {player: string}}}[] = [];
  const port = {postMessage: (raw: string) => posted.push(JSON.parse(raw)), onmessage: null as any};
  (window as any).vtoSite = port;
  onTestFinished(() => {
    (window as any).__vtoPage?.stop();
    delete (window as any).vtoSite;
  });
  const child = await import('../../src/overlay/inject');
  if (window !== window.top) {
    expect((await child.request('GET', '/jobs')).status).toBe(503);
    expect(posted).toHaveLength(0);
  }
  const topPage = window.open('about:blank', '_blank')!;
  onTestFinished(() => topPage.close());
  (topPage as any).vtoSite = port;
  const script = topPage.document.createElement('script');
  script.type = 'module';
  const url = new URL('/src/overlay/inject.ts', location.href);
  script.textContent = 'import { request } from ' + JSON.stringify(url.href) + '; window.request = request;';
  topPage.document.head.append(script);
  await expect.poll(() => typeof (topPage as any).request).toBe('function');
  const request = (topPage as any).request as typeof child.request;
  const job = request('GET', '/jobs', {page_url: location.href});
  const report = request('POST', '/player/report', {player: 'player-1'});
  expect(posted.map(p => p.cmd)).toEqual(['get_job', 'player_report']);
  expect(posted[1].args.report.player).toBe('player-1');
  port.onmessage({data: JSON.stringify({id: posted[1].id, ok: false, error: {status: 403}})});
  port.onmessage({data: JSON.stringify({id: posted[0].id, ok: true, body: {stage: 'ready'}})});
  expect((await report).status).toBe(403);
  expect((await job).body.stage).toBe('ready');
  expect((await request('GET', '/settings')).status).toBe(404);
  expect(posted).toHaveLength(2);
});
