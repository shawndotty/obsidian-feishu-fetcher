/**
 * `src/feishu-fetcher.ts` 的用例 —— URL 解析、文件名清洗、记录重排、
 * token 获取与 fetchData 的请求体/header 特征化。
 * 真实网络与写盘走桩记录，不触发真实请求；判定的是插件自己的纯逻辑与请求形状。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, {
	moduleCache: false,
	alias: { obsidian: new URL('./stubs/obsidian.mjs', import.meta.url).pathname },
});
const { Vault, requestCalls, requestState } = await jiti.import('obsidian');
const FeishuFetcher = (await jiti.import('../src/feishu-fetcher.ts')).default;

const fetchSource = {
	name: 'Demo',
	url: 'https://feishu.cn/base/BASE123?table=tblABC&view=viwXYZ',
	appID: 'APP_ID',
	appSecret: 'APP_SECRET',
	path: '',
	willExport: true,
};

function makeFetcher(source = fetchSource) {
	const app = { vault: new Vault(), commands: { removeCommand() {} } };
	return new FeishuFetcher(source, app);
}

function resetRequests() {
	requestCalls.length = 0;
	requestState.hasMoreRemaining = 0;
	requestState.items = [];
}

test('extractFeishuIds 解析带 query 的飞书链接', () => {
	assert.deepEqual(makeFetcher().extractFeishuIds(fetchSource.url), {
		baseId: 'BASE123',
		tableId: 'tblABC',
		viewId: 'viwXYZ',
	});
});

test('extractFeishuIds 无 query 时 table/view 为空', () => {
	assert.deepEqual(makeFetcher().extractFeishuIds('https://feishu.cn/base/ONLYBASE'), {
		baseId: 'ONLYBASE',
		tableId: '',
		viewId: '',
	});
});

test('extractFeishuIds 只按 URL 结构解析，不校验域名', () => {
	assert.equal(makeFetcher().extractFeishuIds('https://example.com/base/OTHER').baseId, 'OTHER');
});

test('extractFeishuIds 空串回退为三个空值', () => {
	assert.deepEqual(makeFetcher().extractFeishuIds(''), { baseId: '', tableId: '', viewId: '' });
});

test('makeApiUrl 拼出完整检索 URL', () => {
	const fetcher = makeFetcher();
	assert.equal(
		fetcher.makeApiUrl(fetcher.dataBaseIDs),
		'https://open.feishu.cn/open-apis/bitable/v1/apps/BASE123/tables/tblABC/records/search'
	);
});

test('convertToValidFileName 把特殊字符全换成 -', () => {
	assert.equal(
		makeFetcher().convertToValidFileName("  a/b\\c:d'e\"f()（）{}<>.*  "),
		'a-b-c-d-e-f----------'
	);
});

test('reformatRecords 把 type=text 数组拍平成字符串', () => {
	assert.deepEqual(
		makeFetcher().reformatRecords([{ fields: { Title: [{ type: 'text', text: '你好' }] } }]),
		[{ fields: { Title: '你好' } }]
	);
});

test('reformatRecords 把 type=1 对象拍平成字符串', () => {
	assert.deepEqual(
		makeFetcher().reformatRecords([{ fields: { MD: { type: 1, value: [{ text: '世界' }] } } }]),
		[{ fields: { MD: '世界' } }]
	);
});

test('reformatRecords 空数组返回空数组', () => {
	assert.deepEqual(makeFetcher().reformatRecords([]), []);
});

test('getNewApiToken 取回 token 且 POST body 含 appID/appSecret', async () => {
	resetRequests();
	const token = await makeFetcher().getNewApiToken();
	assert.equal(token, 'TOKEN_XYZ');
	assert.equal(requestCalls[0].url, 'https://open.feishu.cn/open-apis/auth/v3/app_access_token/internal/');
	assert.equal(requestCalls[0].method, 'POST');
	assert.deepEqual(JSON.parse(requestCalls[0].body), { app_id: 'APP_ID', app_secret: 'APP_SECRET' });
});

test('fetchData 的请求体与 Authorization header 特征化', async () => {
	resetRequests();
	const records = await makeFetcher().fetchData();
	assert.deepEqual(records, []);
	const recordCall = requestCalls.find((c) => String(c.url).includes('records/search'));
	assert.equal(recordCall.method, 'POST');
	assert.equal(recordCall.headers.Authorization, 'Bearer TOKEN_XYZ');
	assert.deepEqual(JSON.parse(recordCall.body), {
		view_id: 'viwXYZ',
		field_names: ['Title', 'MD', 'SubFolder'],
		filter: {
			conditions: [
				{ field_name: 'UpdatedIn', operator: 'isLessEqual', value: ['1'] },
			],
			conjunction: 'and',
		},
	});
});
