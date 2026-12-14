/**
 * 播放器内核
 *
 * 对接 Stremio 的 stream 对象，按协议里支持的几种形态分别处理：
 *   url          - HTTP 直链（MP4/WebM），直接塞进 <video>
 *   ytId         - YouTube 视频，用 iframe 嵌入播放
 *   externalUrl  - 跳转到站外页面
 *   infoHash     - BT 种子，浏览器无法直接播，提示用户
 *
 * HLS (.m3u8) 走 hls.js（Safari 原生支持则优先用原生）。
 */

import { loadSubtitleTrack, languageName } from './subtitles.js';

const HLS_CDN = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';

let hlsLibPromise = null;

function ensureHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsLibPromise) return hlsLibPromise;

  hlsLibPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = HLS_CDN;
    script.async = true;
    script.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js 加载失败')));
    script.onerror = () => reject(new Error('hls.js 加载失败（网络受限）'));
    document.head.appendChild(script);
  });
  return hlsLibPromise;
}

/** 从 stream.title / name 里猜出画质标签 */
export function detectQuality(stream) {
  const text = `${stream.name || ''} ${stream.title || ''} ${(stream.tag || []).join(' ')}`;
  const m = text.match(/\b(4k|2160p|1080p|720p|480p|360p|240p|144p)\b/i);
  if (m) return m[1].toUpperCase().replace('4K', '2160p');
  if (/\b(4k|uhd)\b/i.test(text)) return '2160p';
  if (/\bhd\b/i.test(text)) return '720p';
  return '';
}

/** 给 stream 排序：画质高的排前面 */
export function sortStreams(streams) {
  const order = { '2160p': 5, '1080p': 4, '720p': 3, '480p': 2, '360p': 1, '240p': 0 };
  return [...streams].sort((a, b) => {
    const qa = order[detectQuality(a)] || 0;
    const qb = order[detectQuality(b)] || 0;
    if (qa !== qb) return qb - qa;
    // 同画质时，优先 ytId / url 这类浏览器可播的
    const pa = playableScore(a);
    const pb = playableScore(b);
    if (pa !== pb) return pb - pa;
    return 0;
  });
}

function playableScore(s) {
  if (s.url) return 3;
  if (s.ytId) return 2;
  if (s.externalUrl) return 1;
  return 0;
}

/** 判断能否在浏览器内直接播放 */
export function isBrowserPlayable(stream) {
  return Boolean(stream && (stream.url || stream.ytId));
}

/** YouTube 缩略图 */
export function ytThumb(ytId) {
  return `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
}

export class Player {
  /**
   * @param {object} opts
   * @param {HTMLVideoElement} opts.video
   * @param {HTMLElement} opts.iframeHost 放 YouTube iframe 的容器
   */
  constructor({ video, iframeHost, onStateChange }) {
    this.video = video;
    this.iframeHost = iframeHost;
    this.onStateChange = onStateChange || (() => {});
    this.hls = null;
    this.ytPlayer = null;
    this.currentStream = null;
    this.subtitleTracks = [];
    this._activeSubtitleUrl = null;
    /** 续播跳转的令牌：每次 load/destroy 自增，避免旧监听器把旧进度写进新视频 */
    this._seekToken = 0;
    this._onTimeUpdate = this._onTimeUpdate.bind(this);
    this._onEnded = this._onEnded.bind(this);
  }

  destroy() {
    this._seekToken++;
    this.video.removeEventListener('timeupdate', this._onTimeUpdate);
    this.video.removeEventListener('ended', this._onEnded);
    this._teardownHls();
    this._teardownYt();
    this._clearSubtitleTracks();
    // 先显式暂停并静音，否则部分浏览器在卸载 src 后仍会残留声音
    try { this.video.pause(); } catch { /* ignore */ }
    this.video.muted = true;
    this.video.removeAttribute('src');
    // 清掉 <source> 子节点（部分浏览器优先使用它）
    while (this.video.firstChild) this.video.removeChild(this.video.firstChild);
    try { this.video.load(); } catch { /* ignore */ }
  }

  _teardownHls() {
    if (this.hls) {
      try { this.hls.destroy(); } catch { /* ignore */ }
      this.hls = null;
    }
  }

  _teardownYt() {
    if (this.ytPlayer) {
      try { this.ytPlayer.remove(); } catch { /* ignore */ }
      this.ytPlayer = null;
    }
    this.iframeHost.innerHTML = '';
  }

  _showVideo() {
    this.iframeHost.style.display = 'none';
    this.video.style.display = '';
  }

  _showIframe() {
    this.video.style.display = 'none';
    this.iframeHost.style.display = '';
  }

  /**
   * 载入一个 stream。
   * @param {object} stream
   * @param {object} opts
   * @param {number} opts.startTime 续播位置（秒）
   */
  async load(stream, { startTime = 0 } = {}) {
    this._seekToken++;
    this.currentStream = stream;
    this._teardownHls();
    this._teardownYt();
    // 注意：这里不要清字幕。字幕由 attachSubtitles() 独占管理，
    // 切换播放源时字幕轨应当保留（同一影片的不同清晰度共用字幕）。

    if (stream.ytId) {
      await this._loadYoutube(stream);
    } else if (stream.url) {
      await this._loadUrl(stream, startTime);
    } else if (stream.externalUrl) {
      this._showIframe();
      this.iframeHost.innerHTML = `
        <div class="ext-redirect">
          <p>该播放源指向站外页面</p>
          <a href="${escapeAttr(stream.externalUrl)}" target="_blank" rel="noopener noreferrer">前往 ${escapeHtml(stream.externalUrl)}</a>
        </div>`;
      this.onStateChange({ kind: 'external' });
      return;
    } else {
      this._showVideo();
      this.video.removeAttribute('src');
      this.video.load();
      this.onStateChange({ kind: 'unsupported', message: '该播放源（种子/未知类型）无法在浏览器中直接播放' });
      return;
    }
  }

  async _loadUrl(stream, startTime) {
    this._showVideo();
    const url = stream.url;
    const isHls = /\.m3u8(\?|$)/i.test(url);

    if (!isHls) {
      this.video.src = url;
      this.video.load();
      this._bindMediaEvents();
      this._seekTo(startTime);
      this.onStateChange({ kind: 'ready', mode: 'direct', stream });
      return;
    }

    // HLS：Safari 原生支持，其它浏览器用 hls.js
    if (this.video.canPlayType('application/vnd.apple.mpegurl')) {
      this.video.src = url;
      this.video.load();
      this._bindMediaEvents();
      this._seekTo(startTime);
      this.onStateChange({ kind: 'ready', mode: 'native-hls', stream });
      return;
    }

    try {
      const Hls = await ensureHls();
      this.hls = new Hls({
        enableWorker: true,
        // hls.js 在清单解析后就会从该位置起播，比 video.currentTime 更早生效
        startPosition: startTime > 0 ? startTime : -1,
      });
      this.hls.loadSource(url);
      this.hls.attachMedia(this.video);
      this.hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          this.hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          this.hls.recoverMediaError();
        } else {
          this.onStateChange({ kind: 'error', message: `HLS 播放失败：${data.details}` });
        }
      });
      this._bindMediaEvents();
      this._seekTo(startTime);
      this.onStateChange({ kind: 'ready', mode: 'hls.js', stream });
    } catch (err) {
      this.onStateChange({ kind: 'error', message: err.message });
    }
  }

  async _loadYoutube(stream) {
    this._showIframe();
    const id = encodeURIComponent(stream.ytId);
    this.iframeHost.innerHTML = `
      <div class="yt-wrap">
        <iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0"
                title="YouTube 播放器" allow="accelerometer; autoplay; clipboard-write;
                encrypted-media; gyroscope; picture-in-picture; web-share"
                allowfullscreen></iframe>
      </div>`;
    this.onStateChange({ kind: 'ready', mode: 'youtube', stream });
  }

  /**
   * 在媒体元数据就绪后跳到续播位置。
   * 直链、原生 HLS、hls.js 三条路径都走这里；令牌保证切源/离开页面后旧跳转不会生效。
   */
  _seekTo(seconds) {
    if (!(seconds > 0)) return;
    const token = this._seekToken;
    const apply = () => {
      if (token !== this._seekToken) return;
      const duration = this.video.duration;
      const target = isFinite(duration) && duration > 0
        ? Math.min(seconds, Math.max(0, duration - 1))
        : seconds;
      try { this.video.currentTime = target; } catch { /* 尚未可跳转 */ }
      this.onStateChange({
        kind: 'time',
        currentTime: this.video.currentTime,
        duration: duration || 0,
      });
    };
    if (this.video.readyState >= 1) {
      apply();
    } else {
      this.video.addEventListener('loadedmetadata', apply, { once: true });
    }
  }

  _bindMediaEvents() {
    this.video.removeEventListener('timeupdate', this._onTimeUpdate);
    this.video.removeEventListener('ended', this._onEnded);
    this.video.addEventListener('timeupdate', this._onTimeUpdate);
    this.video.addEventListener('ended', this._onEnded);
  }

  _onTimeUpdate() {
    this.onStateChange({
      kind: 'time',
      currentTime: this.video.currentTime,
      duration: this.video.duration || 0,
    });
  }

  _onEnded() {
    this.onStateChange({ kind: 'ended' });
  }

  /**
   * 挂载字幕。
   * @param {Array} subtitles 插件返回的 subtitles 数组
   * @returns {Promise<Array>} 可用的字幕轨列表
   */
  async attachSubtitles(subtitles) {
    this._clearSubtitleTracks();
    const usable = [];
    for (const sub of subtitles || []) {
      if (!sub || !sub.url) continue;
      try {
        const track = await loadSubtitleTrack(sub);
        usable.push({
          ...sub,
          label: sub.title || languageName(sub.lang),
          langName: languageName(sub.lang),
          blobUrl: track.url,
          format: track.format,
          revoke: track.revoke,
        });
      } catch {
        // 单个字幕失败不影响其他
      }
    }
    this.subtitleTracks = usable;

    // 挂到 <video>
    for (const item of usable) {
      const el = document.createElement('track');
      el.kind = 'subtitles';
      el.label = item.label;
      el.srclang = item.lang || 'und';
      el.src = item.blobUrl;
      this.video.appendChild(el);
    }

    // 中文轨默认显示。注意 textTracks 是 TextTrackList——只有 length 和索引，
    // 没有 forEach/map 等数组方法，必须按索引遍历。
    const tracks = this.video.textTracks;
    const zhIndex = usable.findIndex(
      (t) => t.lang === 'chi' || t.lang === 'zho' || t.lang === 'zxx' || t.lang === 'chs'
    );
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].mode = i === zhIndex ? 'showing' : 'disabled';
    }
    this._activeSubtitleUrl = zhIndex >= 0 ? usable[zhIndex].id : null;

    return usable;
  }

  _clearSubtitleTracks() {
    this.video.querySelectorAll('track').forEach((t) => t.remove());
    this.subtitleTracks.forEach((t) => t.revoke && t.revoke());
    this.subtitleTracks = [];
  }

  /** 切换字幕轨：传 null 表示关闭字幕 */
  setSubtitle(trackId) {
    const tracks = this.video.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].mode = 'disabled';
    }
    this._activeSubtitleUrl = trackId;
    if (!trackId) {
      this.onStateChange({ kind: 'subtitle', trackId: null });
      return;
    }
    const item = this.subtitleTracks.find((t) => t.id === trackId || t.blobUrl === trackId);
    if (!item) return;
    for (let i = 0; i < tracks.length; i++) {
      const src = tracks[i].src || '';
      if (src === item.blobUrl || src.endsWith(item.blobUrl)) {
        tracks[i].mode = 'showing';
        break;
      }
    }
    this.onStateChange({ kind: 'subtitle', trackId, label: item.label });
  }

  get activeSubtitleId() {
    return this._activeSubtitleUrl;
  }

  seek(seconds) {
    if (this.video.readyState) this.video.currentTime = seconds;
  }

  get currentTime() {
    return this.video.currentTime || 0;
  }

  get duration() {
    return this.video.duration || 0;
  }

  play() {
    return this.video.play();
  }

  pause() {
    this.video.pause();
  }
}

export function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

export function escapeAttr(str) {
  return escapeHtml(str);
}
