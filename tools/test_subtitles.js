/**
 * 字幕转换单元测试
 * 用法: node tools/test_subtitles.js
 */
import { srtToVtt, languageName } from '../js/subtitles.js';

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

console.log('=== 1. 标准 SRT ===');
const srt = `1
00:00:01,000 --> 00:00:04,000
第一行字幕

2
00:00:05,500 --> 00:00:09,250
第二行字幕`;
const vtt = srtToVtt(srt);
check('含 WEBVTT 头', vtt.startsWith('WEBVTT'));
check('逗号转为点', vtt.includes('00:00:01.000 --> 00:00:04.000'));
check('保留两条字幕', (vtt.match(/-->/g) || []).length === 2);
check('保留文本内容', vtt.includes('第一行字幕') && vtt.includes('第二行字幕'));

console.log('\n=== 2. 带序号/空行/CRLF ===');
const messy = '1\r\n00:00:02,000 --> 00:00:03,000\r\n带序号\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\n第二条';
const vtt2 = srtToVtt(messy);
check('CRLF 正常解析', (vtt2.match(/-->/g) || []).length === 2);
check('文本正确', vtt2.includes('带序号') && vtt2.includes('第二条'));

console.log('\n=== 3. BOM 处理 ===');
const withBom = '\uFEFF1\n00:00:01,000 --> 00:00:02,000\nBOM内容';
const vtt3 = srtToVtt(withBom);
check('BOM 被剥离', vtt3.startsWith('WEBVTT'));
check('内容未丢失', vtt3.includes('BOM内容'));

console.log('\n=== 4. 多行字幕 ===');
const multi = '1\n00:00:01,000 --> 00:00:04,000\n第一行\n第二行';
const vtt4 = srtToVtt(multi);
check('多行被合并保留', vtt4.includes('第一行\n第二行'));

console.log('\n=== 5. 异常输入 ===');
check('空输入不崩溃', srtToVtt('').trim() === 'WEBVTT');
check('无时间轴被忽略', !srtToVtt('随便一段文字').includes('-->'));
check('null 不崩溃', srtToVtt(null).trim() === 'WEBVTT');

console.log('\n=== 6. 语言名映射 ===');
check('eng -> 英语', languageName('eng') === '英语');
check('chi -> 中文', languageName('chi') === '中文');
check('未知语言回退大写', languageName('xyz') === 'XYZ');
check('空值', languageName('') === '未知');

console.log(`\n${'='.repeat(40)}`);
console.log(`通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail > 0 ? 1 : 0);
