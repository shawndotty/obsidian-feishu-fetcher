/**
 * `src/feishu-fetcher.ts` 的用例 —— URL 解析、文件名清洗、记录重排、
 * 请求体/header 特征化，以及附件分流与默认关回归。
 * 真实网络与写盘走桩记录，不触发真实请求。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, {
	moduleCache: false,
	alias: { obsidian: new URL('./stubs/obsidian.mjs', import.meta.url).pathname },
});
const { Vault } = await jiti.import('obsidian');
const FeishuFetcher = (await jiti.import('../src/feishu-fetcher.ts')).default;
const { resolveAttachmentConfig } = await jiti.import('../src/attachment-fields.ts');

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

function stubFetch(handler) {
	const original = global.fetch;
	const calls = [];
	global.fetch = async (url, opts) => {
		calls.push({ url, opts });
		return handler(String(url), opts);
	};
	return { calls, restore: () => { global.fetch = original; } };
}

function defaultFetch(items = []) {
	return stubFetch((url) => {
		if (url.includes('auth/v3')) {
			return { ok: true, json: async () => ({ app_access_token: 'TOKEN_XYZ' }) };
		}
		if (url.includes('/fields')) {
			return {
				ok: true,
				json: async () => ({
					code: 0,
					data: { items: [{ field_name: 'Attachment', field_id: 'fldATT' }] },
				}),
			};
		}
		if (url.includes('/download')) {
			return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
		}
		return {
			ok: true,
			json: async () => ({ data: { items, has_more: false } }),
		};
	});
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

test('reformatRecords 把 record_id 映射为 id', () => {
	assert.deepEqual(
		makeFetcher().reformatRecords([{ record_id: 'recX', fields: { Title: 'T' } }]),
		[{ record_id: 'recX', id: 'recX', fields: { Title: 'T' } }]
	);
});

test('reformatRecords 空数组返回空数组', () => {
	assert.deepEqual(makeFetcher().reformatRecords([]), []);
});

test('getNewApiToken 取回 token 且 POST body 含 appID/appSecret', async () => {
	const { calls, restore } = defaultFetch();
	try {
		const token = await makeFetcher().getNewApiToken();
		assert.equal(token, 'TOKEN_XYZ');
		assert.equal(calls[0].url, 'https://open.feishu.cn/open-apis/auth/v3/app_access_token/internal/');
		assert.equal(calls[0].opts.method, 'POST');
		assert.deepEqual(JSON.parse(calls[0].opts.body), { app_id: 'APP_ID', app_secret: 'APP_SECRET' });
	} finally {
		restore();
	}
});

test('未开附件时 fetchData 的请求体与 Authorization header 特征化', async () => {
	const { calls, restore } = defaultFetch();
	try {
		const records = await makeFetcher().fetchData();
		assert.deepEqual(records, []);
		const recordCall = calls.find((call) => call.url.includes('records/search'));
		assert.equal(recordCall.opts.method, 'POST');
		assert.equal(recordCall.opts.headers.Authorization, 'Bearer TOKEN_XYZ');
		assert.deepEqual(JSON.parse(recordCall.opts.body), {
			view_id: 'viwXYZ',
			field_names: ['Title', 'MD', 'SubFolder'],
			filter: {
				conditions: [
					{ field_name: 'UpdatedIn', operator: 'isLessEqual', value: ['1'] },
				],
				conjunction: 'and',
			},
		});
	} finally {
		restore();
	}
});

test('附件源请求九列本地化列名且不生成服务端日期 filter', async () => {
	const { calls, restore } = defaultFetch();
	try {
		const source = {
			...fetchSource,
			fieldNames: {
				title: '标题', md: 'MD', subFolder: '子文件夹', extension: '扩展名',
				updatedTime: '更新时间', attachment: '附件', chunks: '附件分片数',
				size: '附件大小', hash: '附件哈希',
			},
			attachmentSync: { enabled: true },
		};
		const fetcher = makeFetcher(source);
		await fetcher.fetchData(resolveAttachmentConfig(source));
		const recordCall = calls.find((call) => call.url.includes('records/search'));
		const body = JSON.parse(recordCall.opts.body);
		assert.deepEqual(body.field_names, [
			'标题', 'MD', '子文件夹', '扩展名', '更新时间',
			'附件', '附件分片数', '附件大小', '附件哈希',
		]);
		assert.equal(body.filter, undefined);
	} finally {
		restore();
	}
});

test('连续失败 3 次即退出，不死循环', async () => {
	const { calls, restore } = stubFetch(() => ({
		ok: false, status: 500, json: async () => ({}),
	}));
	try {
		const fetcher = makeFetcher();
		fetcher.setNewApiToken = async () => { fetcher.apiToken = 'TOKEN'; };
		const records = await fetcher.getAllRecordsFromTable('https://x/search', {});
		assert.deepEqual(records, []);
		assert.equal(calls.length, 3);
	} finally {
		restore();
	}
});

test('未开附件时写盘行为零回归（NewDemo 口径）', async () => {
	const items = [{
		record_id: 'r1',
		fields: { Title: 'Demo Note', MD: '正文', SubFolder: '', UpdatedIn: 1 },
	}];
	const { restore } = defaultFetch(items);
	try {
		const fetcher = makeFetcher({ ...fetchSource, path: 'NewDemo1' });
		await fetcher.createOrUpdateNotesInOBFromSourceTable(fetcher.fetchSource);
		assert.equal(fetcher.vault.files.get('NewDemo1/Demo Note.md'), '正文');
		assert.equal(fetcher.vault.files.has('NewDemo1/Demo Note.txt'), false);
	} finally {
		restore();
	}
});

test('附件命中时写二进制而非 md', async () => {
	const items = [{
		record_id: 'r1',
		fields: {
			Title: 'pic',
			Attachment: [{ file_token: 'tok1', name: 'pic.png' }],
			Extension: 'png',
		},
	}];
	const { restore } = defaultFetch(items);
	try {
		const source = {
			...fetchSource,
			path: 'NewDemo1',
			attachmentSync: { enabled: true },
		};
		const fetcher = makeFetcher(source);
		await fetcher.createOrUpdateNotesInOBFromSourceTable(source);
		assert.ok(fetcher.vault.files.has('NewDemo1/pic.png'));
		assert.equal(fetcher.vault.files.has('NewDemo1/pic.md'), false);
	} finally {
		restore();
	}
});
