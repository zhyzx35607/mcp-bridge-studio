import assert from 'node:assert/strict';
import { buildTableCsv, extractTableCandidates, formatTableValue, getTableColumns } from '../src/tool_result_table/result_data.js';

const result = {
  content: [{ type: 'text', text: '这里只是普通说明。' }],
  structuredContent: {
    orders: [
      { 订单号: 'A-1', 金额: 12.5, 客户: { 姓名: '林小雨' } },
      { 订单号: 'A-2', 金额: 8, 状态: '已完成' },
    ],
  },
};
const candidates = extractTableCandidates(result);
assert.equal(candidates.length, 1);
assert.equal(candidates[0].path, 'structuredContent.orders');
const columns = getTableColumns(candidates[0].rows);
assert.deepEqual(columns.map(({ key }) => key), ['订单号', '金额', '客户', '状态']);
assert.match(formatTableValue(candidates[0].rows[0].客户), /林小雨/);

const csv = buildTableCsv([candidates[0].rows[0]], [columns[0], columns[2]]);
assert.ok(csv.startsWith('\uFEFF'));
assert.match(csv, /订单号/);
assert.match(csv, /客户/);
assert.match(csv, /林小雨/);
assert.doesNotMatch(csv, /金额|状态/);

const textResult = { content: [{ type: 'text', text: '{"matches":[{"名称":"茶馆"}]}' }] };
assert.equal(extractTableCandidates(textResult)[0].path, 'content[0].text.matches');

console.log('工具结果表格数据冒烟测试通过');
