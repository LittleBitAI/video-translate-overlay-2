(() => {
  'use strict';

  const REPO = 'LittleBitAI/video-translate-overlay-2';
  const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=20`;
  const FALLBACK_PAGE = `https://github.com/${REPO}/releases/latest`;
  const APPROVED_MARKER = '<!-- vto-approved:v1 -->';
  const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ── 1. 테마 전환 (다크 기본, 라이트 선택 지원) ─────────────────── */
  const root = document.documentElement;
  const savedTheme = (() => {
    try { return localStorage.getItem('vto-overview-theme'); } catch { return null; }
  })();
  if (savedTheme === 'light' || savedTheme === 'dark') {
    root.setAttribute('data-theme', savedTheme);
  }

  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    const syncLabel = () => {
      const isLight = root.getAttribute('data-theme') === 'light';
      btn.setAttribute('aria-pressed', String(isLight));
      btn.setAttribute('aria-label', isLight ? '다크 모드로 전환' : '라이트 모드로 전환');
      btn.setAttribute('title', isLight ? '다크 모드로 전환' : '라이트 모드로 전환');
    };
    syncLabel();
    btn.addEventListener('click', () => {
      const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('vto-overview-theme', next); } catch {}
      syncLabel();
    });
  });

  /* ── 2. 최신 승인 릴리스 자동 연동 (실패 시 /releases/latest 폴백) ─ */
  function parseVersion(tag) {
    const m = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(String(tag || ''));
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  }

  function compareVersion(a, b) {
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  }

  function formatSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }

  async function hydrateLatestRelease() {
    const targets = document.querySelectorAll('[data-release-asset], [data-release-version]');
    if (!targets.length) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return;
      const list = await res.json();
      if (!Array.isArray(list)) return;

      let best = null;
      let bestVer = null;
      for (const rel of list) {
        if (!rel || rel.draft || rel.prerelease) continue;
        const ver = parseVersion(rel.tag_name);
        if (!ver) continue;
        const body = typeof rel.body === 'string' ? rel.body : '';
        if (!body.split(/\r?\n/).includes(APPROVED_MARKER)) continue;
        if (!bestVer || compareVersion(ver, bestVer) > 0) {
          best = rel;
          bestVer = ver;
        }
      }
      if (!best) return;

      const version = best.tag_name.slice(1);
      const assets = Array.isArray(best.assets) ? best.assets : [];

      document.querySelectorAll('[data-release-version]').forEach((el) => {
        el.textContent = `v${version}`;
      });

      const suffixes = {
        windows: `video-translate-overlay-${version}-windows-x64-setup.exe`,
        android: `video-translate-overlay-${version}-arm64.apk`,
        'macos-arm64': `video-translate-overlay-${version}-macos-arm64.dmg`,
        'macos-x64': `video-translate-overlay-${version}-macos-x64.dmg`,
        ios: `video-translate-overlay-${version}-ios-unsigned.ipa`,
      };

      document.querySelectorAll('[data-release-asset]').forEach((link) => {
        const key = link.getAttribute('data-release-asset');
        const expectedName = suffixes[key];
        if (!expectedName) return;
        const match = assets.find(
          (a) =>
            a &&
            a.name === expectedName &&
            a.state === 'uploaded' &&
            a.size > 0 &&
            typeof a.browser_download_url === 'string' &&
            a.browser_download_url.startsWith(`https://github.com/${REPO}/releases/download/v${version}/`)
        );
        if (match) {
          link.setAttribute('href', match.browser_download_url);
          const metaEl = link.querySelector('[data-asset-meta]');
          if (metaEl) {
            const size = formatSize(match.size);
            metaEl.textContent = size ? `v${version} · ${size}` : `v${version}`;
          }
        } else {
          link.setAttribute('href', FALLBACK_PAGE);
        }
      });
    } catch {
      /* 네트워크 실패 시 기본 href(/releases/latest)가 그대로 동작 */
    }
  }

  void hydrateLatestRelease();

  /* ── 3. 히어로 4단계 학습 루프 탭 (clip-path 인디케이터 + 키보드 탐색) ─ */
  document.querySelectorAll('[data-loop-stage]').forEach((stage) => {
    const tabs = [...stage.querySelectorAll('[role="tab"]')];
    const panels = [...stage.querySelectorAll('[data-stage-panel]')];
    const overlay = stage.querySelector('.stage-tabs-overlay');
    const captionEl = stage.querySelector('[data-stage-caption]');
    if (!tabs.length || tabs.length !== panels.length) return;

    let active = 0;

    function select(index, focusTab = false) {
      active = ((index % tabs.length) + tabs.length) % tabs.length;
      tabs.forEach((tab, i) => {
        const on = i === active;
        tab.setAttribute('aria-selected', String(on));
        tab.setAttribute('tabindex', on ? '0' : '-1');
      });
      panels.forEach((panel, i) => {
        const on = i === active;
        panel.classList.toggle('is-active', on);
        panel.setAttribute('aria-hidden', String(!on));
      });
      if (overlay) {
        const left = (active / tabs.length) * 100;
        const right = 100 - ((active + 1) / tabs.length) * 100;
        overlay.style.clipPath = `inset(0 ${right.toFixed(2)}% 0 ${left.toFixed(2)}% round 8px)`;
      }
      if (captionEl) {
        const title = panels[active].getAttribute('data-caption-title') || '';
        const text = panels[active].getAttribute('data-caption-text') || '';
        captionEl.innerHTML = '';
        if (title) {
          const strong = document.createElement('strong');
          strong.textContent = title;
          captionEl.appendChild(strong);
        }
        captionEl.appendChild(document.createTextNode(text));
      }
      if (focusTab) tabs[active].focus();
    }

    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => select(i));
      tab.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); select(i + 1, true); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); select(i - 1, true); }
        else if (e.key === 'Home') { e.preventDefault(); select(0, true); }
        else if (e.key === 'End') { e.preventDefault(); select(tabs.length - 1, true); }
      });
    });

    select(0);
  });

  /* ── 4. AI 시각화 쇼케이스 탭 전환 ─────────────────────────────── */
  document.querySelectorAll('[data-visual-switcher]').forEach((box) => {
    const tabs = [...box.querySelectorAll('[role="tab"]')];
    const panels = [...box.querySelectorAll('[data-visual-panel]')];
    const cap = box.querySelector('[data-visual-caption]');
    if (!tabs.length || tabs.length !== panels.length) return;

    function select(index, focusTab = false) {
      const idx = ((index % tabs.length) + tabs.length) % tabs.length;
      tabs.forEach((t, i) => {
        const on = i === idx;
        t.setAttribute('aria-selected', String(on));
        t.setAttribute('tabindex', on ? '0' : '-1');
      });
      panels.forEach((p, i) => {
        const on = i === idx;
        p.classList.toggle('is-active', on);
        p.setAttribute('aria-hidden', String(!on));
      });
      if (cap) {
        cap.textContent = panels[idx].getAttribute('data-caption') || '';
      }
      if (focusTab) tabs[idx].focus();
    }

    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(i));
      t.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); select(i + 1, true); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); select(i - 1, true); }
      });
    });

    select(0);
  });

  /* ── 5. 단일 회차 스크롤 리빌 (오프라인·JS 실패 안전) ─────────── */
  const revealNodes = [...document.querySelectorAll('[data-reveal], [data-stagger]')];
  if (revealNodes.length && 'IntersectionObserver' in window) {
    root.classList.add('motion-ready');
    if (REDUCED_MOTION) {
      revealNodes.forEach((el) => {
        if (el.hasAttribute('data-reveal')) el.setAttribute('data-reveal', 'visible');
        if (el.hasAttribute('data-stagger')) el.setAttribute('data-stagger', 'visible');
      });
    } else {
      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target;
            if (el.hasAttribute('data-reveal')) el.setAttribute('data-reveal', 'visible');
            if (el.hasAttribute('data-stagger')) el.setAttribute('data-stagger', 'visible');
            observer.unobserve(el);
          }
        },
        { rootMargin: '0px 0px -48px 0px', threshold: 0.08 }
      );
      revealNodes.forEach((el) => observer.observe(el));
    }
  }

  /* ── 6. 스크린샷 확대 라이트박스 (<dialog>) ────────────────────── */
  const zooms = [...document.querySelectorAll('a.zoom')];
  if (zooms.length && typeof HTMLDialogElement === 'function') {
    const dialog = document.createElement('dialog');
    dialog.className = 'lightbox';
    dialog.setAttribute('aria-label', '화면 확대 보기');
    dialog.innerHTML =
      '<div class="lightbox-shell">' +
      '<div class="lightbox-bar"><span data-lb-title></span><button type="button" class="lightbox-close">닫기</button></div>' +
      '<div class="lightbox-body"><img data-lb-img alt=""></div>' +
      '</div>';
    document.body.appendChild(dialog);

    const lbImg = dialog.querySelector('[data-lb-img]');
    const lbTitle = dialog.querySelector('[data-lb-title]');
    const lbClose = dialog.querySelector('.lightbox-close');

    lbClose.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });

    zooms.forEach((link) => {
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const href = link.getAttribute('href');
        const img = link.querySelector('img');
        if (!href) return;
        e.preventDefault();
        lbImg.setAttribute('src', href);
        lbImg.setAttribute('alt', img?.getAttribute('alt') || '');
        lbTitle.textContent = link.getAttribute('data-title') || img?.getAttribute('alt') || '실제 앱 화면';
        dialog.showModal();
      });
    });
  }
})();
