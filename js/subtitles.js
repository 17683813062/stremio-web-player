/**
 * 字幕格式转换
 *
 * 浏览器 <track> 元素只认 WebVTT (.vtt)，而插件的字幕资源常常是 .srt。
 * 这里把 SRT 转成 VTT，并统一编码成 Blob URL 给 <track> 用。
 *
 * 同时处理带 BOM、CRLF、以及 ASS 风格的少数情况。
 */

/** SRT -> VTT 文本 */
export function srtToVtt(srtText) {
  const raw = String(srtText || '').replace(/^﻿/, '');
  const normalized = raw.replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);

  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '');
    if (!lines.length) continue;

    // 找到时间轴行
    const timeIndex = lines.findIndex((l) => l.includes('-->'));
    if (timeIndex === -1) continue;

    const timeLine = lines[timeIndex].trim();
    const body = lines.slice(timeIndex + 1).join('\n');
    if (!body.trim()) continue;

    // 统一时间码格式：00:00:01,500 -> 00:00:01.500
    const arrow = timeLine.indexOf('-->');
    const start = timeLine.slice(0, arrow).trim().replace(',', '.');
    const end = timeLine.slice(arrow + 3).trim().split(/\s+/)[0].replace(',', '.');
    if (!start || !end) continue;

    cues.push(`${start} --> ${end}\n${body}`);
  }

  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

/**
 * 拉取字幕并转成可用的 Blob URL。
 * 已经是 VTT 的直接用。
 * @returns {Promise<{url: string, revoke: () => void, format: string}>}
 */
export async function loadSubtitleTrack(subtitle) {
  const resp = await fetch(subtitle.url);
  if (!resp.ok) throw new Error(`字幕下载失败 ${resp.status}`);

  const text = await resp.text();
  const isVtt = /^\s*WEBVTT/i.test(text);
  const content = isVtt ? text : srtToVtt(text);

  const blob = new Blob([content], { type: 'text/vtt;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  return {
    url,
    format: isVtt ? 'vtt' : 'srt',
    revoke: () => URL.revokeObjectURL(url),
  };
}

/** 语言代码 -> 中文显示名 */
const LANG_NAMES = {
  eng: '英语', chi: '中文', zho: '中文', chs: '简体中文', cht: '繁体中文',
  jpn: '日语', kor: '韩语', fra: '法语', fre: '法语', deu: '德语', ger: '德语',
  spa: '西班牙语', ita: '意大利语', rus: '俄语', por: '葡萄牙语',
  ara: '阿拉伯语', hin: '印地语', tha: '泰语', vie: '越南语', ind: '印尼语',
  tur: '土耳其语', pol: '波兰语', nld: '荷兰语', swe: '瑞典语',
};

export function languageName(code) {
  if (!code) return '未知';
  const key = String(code).toLowerCase();
  return LANG_NAMES[key] || key.toUpperCase();
}
