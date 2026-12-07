/**
 * 附件下载/还原与飞书 extra 构造的用例。
 * 覆盖：三语 meta 列名、乱序分片拼接、size/hash 不符零写入、缺片只落分片、
 * .obsidian/... 走 writeBinary、缺 field_id 的告警降级与报错。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, {
	moduleCache: false,
	alias: { obsidian: new URL('./stubs/obsidian.mjs', import.meta.url).pathname },
});
const { Vault, notices } = await jiti.import('obsidian');
const {
	splitBaseAndExt,
	parsePartFileName,
	makePartFileName,
	concatBytes,
	shortHash,
	sanitizeExternalPath,
	isPathUnder,
	AttachmentSyncer,
} = await jiti.import('../src/attachment-sync.ts');
const {
	FeishuSchemaFetcher,
	buildAttachmentExtra,
} = await jiti.import('../src/feishu-schema.ts');
const { resolveAttachmentConfig } = await jiti.import('../src/attachment-fields.ts');

const source = {
	name: 'Demo',
	url: '',
	appID: '',
	appSecret: '',
	path: 'Notes',
	willExport: true,
	fieldNames: {
		attachment: '附件',
		chunks: '附件分片数',
		size: '附件大小',
		hash: '附件哈希',
	},
	attachmentSync: { enabled: true },
};
const config = resolveAttachmentConfig(source);

function okBytes(bytes) {
	return { ok: true, arrayBuffer: async () => bytes.buffer };
}

function failed() {
	return { ok: false, status: 403 };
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

function makeSyncer(options = {}) {
	const vault = new Vault();
	const syncer = new AttachmentSyncer(vault, {
		apiUrlRoot: 'https://open.feishu.cn/open-apis/bitable/v1/',
		getToken: () => 'TOKEN',
		buildExtra: async () => null,
		...options,
	});
	return { vault, syncer };
}

test('splitBaseAndExt / makePartFileName / parsePartFileName 两位补零闭环', () => {
	assert.deepEqual(splitBaseAndExt('pic.part01-02.png'), ['pic.part01-02', 'png']);
	assert.equal(makePartFileName('pic.png', 2, 12), 'pic.part02-12.png');
	assert.deepEqual(parsePartFileName('pic.part02-12.png'), {
		base: 'pic',
		ext: 'png',
		index: 2,
		total: 12,
		name: 'pic.png',
	});
	assert.equal(parsePartFileName('pic.png'), null);
	assert.equal(parsePartFileName('pic.part03-02.png'), null);
});

test('concatBytes 按传入顺序拼接，shortHash 稳定且定宽', () => {
	const merged = concatBytes([
		new Uint8Array([1, 2]),
		new Uint8Array([3]),
	]);
	assert.deepEqual([...merged], [1, 2, 3]);
	assert.match(shortHash(new Uint8Array([1, 2, 3])), /^[0-9a-f]{8}$/);
	assert.equal(shortHash(new Uint8Array([1, 2, 3])), shortHash(new Uint8Array([1, 2, 3])));
});

test('sanitizeExternalPath 拒绝 .. / 绝对路径 / 盘符', () => {
	notices.length = 0;
	assert.equal(sanitizeExternalPath('../etc'), '');
	assert.equal(sanitizeExternalPath('/etc'), '');
	assert.equal(sanitizeExternalPath('C:\\tmp'), '');
	assert.equal(sanitizeExternalPath('Feishu/子目录'), 'Feishu/子目录');
	assert.ok(notices.length >= 3);
});

test('isPathUnder 用严格前缀边界，不让 Demo/Feishu-old 误命中', () => {
	assert.equal(isPathUnder('Demo/Feishu', 'Demo'), true);
	assert.equal(isPathUnder('Demo/Feishu-old', 'Demo/Feishu'), false);
});

test('buildAttachmentExtra 成功时产出 encodeURIComponent 的 bitablePerm', () => {
	const schema = { ids: new Map([['附件', 'fldABC']]) };
	const extra = buildAttachmentExtra(
		{
			tableId: 'tbl1',
			recordId: 'rec1',
			attachmentField: '附件',
			schema,
			attachments: [{ file_token: 'tok' }],
		},
		['tok']
	);
	assert.deepEqual(JSON.parse(decodeURIComponent(extra)), {
		bitablePerm: {
			tableId: 'tbl1',
			attachments: { fldABC: { rec1: ['tok'] } },
		},
	});
});

test('缺 field_id：附件自带 url 全有时告警降级，否则报错，均返回 null', () => {
	notices.length = 0;
	const base = {
		tableId: 'tbl1',
		recordId: 'rec1',
		attachmentField: '附件',
		schema: null,
		schemaError: 'no token',
	};
	assert.equal(
		buildAttachmentExtra(
			{ ...base, attachments: [{ url: 'https://x' }] },
			['tok']
		),
		null
	);
	assert.match(notices[0], /url/);

	notices.length = 0;
	assert.equal(
		buildAttachmentExtra({ ...base, attachments: [{ file_token: 'tok' }] }, ['tok']),
		null
	);
	assert.doesNotMatch(notices[0], /url/);
});

test('FeishuSchemaFetcher 翻页取 schema 并按 baseId:tableId 缓存', async () => {
	const { restore } = stubFetch(async (url) => ({
		ok: true,
		json: async () => ({
			code: 0,
			data: {
				items: [{ field_name: '附件', field_id: 'fldABC', type: 17 }],
				page_token: url.includes('page_token') ? '' : 'PAGE2',
			},
		}),
	}));
	try {
		const client = new FeishuSchemaFetcher('https://open.feishu.cn/open-apis/bitable/v1/');
		const schema = await client.fetchTableSchema('TOKEN', 'BASE', 'tbl1');
		assert.equal(schema.ids.get('附件'), 'fldABC');
		const again = await client.fetchTableSchema('TOKEN', 'BASE', 'tbl1');
		assert.equal(again, schema);
	} finally {
		restore();
	}
});

test('fetchAttachmentBytes 优先 url，失败回落 drive download 并带 extra', async () => {
	const { calls, restore } = stubFetch((url) =>
		url === 'https://signed.example/part' ? failed() : okBytes(new Uint8Array([7]))
	);
	try {
		const { syncer } = makeSyncer();
		const bytes = await syncer.fetchAttachmentBytes(
			{ url: 'https://signed.example/part', file_token: 'tok' },
			'EXTRA%2F'
		);
		assert.deepEqual([...bytes], [7]);
		assert.equal(calls.length, 2);
		assert.equal(calls[0].opts.headers.Authorization, 'Bearer TOKEN');
		assert.match(calls[1].url, /drive\/v1\/medias\/tok\/download\?extra=EXTRA%2F/);
	} finally {
		restore();
	}
});

test('downloadAttachmentForRecord 按 name 分组、显式排序并列出缺片', async () => {
	const { restore } = stubFetch(() => okBytes(new Uint8Array([1])));
	try {
		const fields = {
			附件: [
				{ name: 'pic.part02-03.png', file_token: 't2' },
				{ name: 'pic.part01-03.png', file_token: 't1' },
			],
			附件分片数: 3,
			附件大小: 10,
			附件哈希: 'abc',
		};
		const { syncer } = makeSyncer();
		const result = await syncer.downloadAttachmentForRecord('rec1', fields, config);
		assert.equal(result.ok, true);
		assert.deepEqual(result.groups[0].missing, [3]);
		assert.deepEqual(
			result.groups[0].parts.map((part) => part.index),
			[1, 2]
		);
		assert.deepEqual(result.groups[0].meta, { chunks: 3, size: 10, hash: 'abc' });
	} finally {
		restore();
	}
});

test('缺片只落分片、不拼错文件', async () => {
	const { restore } = stubFetch((url) =>
		okBytes(new Uint8Array([url.includes('t1') ? 1 : 2]))
	);
	try {
		const { vault, syncer } = makeSyncer();
		const fields = {
			附件: [
				{ name: 'pic.part01-03.png', file_token: 't1' },
				{ name: 'pic.part02-03.png', file_token: 't2' },
			],
		};
		const outcome = await syncer.restoreAttachmentFromRecord(
			'rec1', fields, 'pic', 'png', 'Notes', config
		);
		assert.equal(outcome.raw, 2);
		assert.equal(outcome.restored, 0);
		assert.equal(vault.files.has('Notes/pic.png'), false);
		assert.ok(vault.files.has('Notes/pic.part01-03.png'));
	} finally {
		restore();
	}
});

test('size/hash 不符零写入', async () => {
	const bytes = new Uint8Array([1, 2, 3]);
	const { restore } = stubFetch(() => okBytes(bytes));
	try {
		const { vault, syncer } = makeSyncer();
		const fields = {
			附件: [{ name: 'pic.png', file_token: 't1' }],
			附件大小: 99,
			附件哈希: shortHash(bytes),
		};
		const outcome = await syncer.restoreAttachmentFromRecord(
			'rec1', fields, 'pic', 'png', 'Notes', config
		);
		assert.equal(outcome.failed, 1);
		assert.equal(outcome.restored, 0);
		assert.equal(vault.writes.length, 0);
	} finally {
		restore();
	}
});

test('校验通过走 modifyBinary；.obsidian/... 走 writeBinary', async () => {
	const bytes = new Uint8Array([1, 2, 3]);
	const { restore } = stubFetch(() => okBytes(bytes));
	try {
		const { vault, syncer } = makeSyncer();
		const fields = {
			附件: [{ name: 'pic.png', file_token: 't1' }],
			附件大小: 3,
			附件哈希: shortHash(bytes),
		};
		const outcome = await syncer.restoreAttachmentFromRecord(
			'rec1', fields, 'pic', 'png', 'Notes', config
		);
		assert.equal(outcome.restored, 1);
		assert.ok(vault.writes.some((write) => write.binary && write.path === 'Notes/pic.png'));

		await syncer.writeAttachmentFileIfChanged('.obsidian/plugins/x/pic.png', bytes);
		const cfgWrite = vault.writes.find((write) => write.path.startsWith('.obsidian'));
		assert.equal(cfgWrite.binary, true);
	} finally {
		restore();
	}
});

test('skipDownload 早退，不发起任何下载', async () => {
	const { calls, restore } = stubFetch(() => okBytes(new Uint8Array([1])));
	try {
		const { syncer } = makeSyncer();
		const skipConfig = { ...config, skipDownload: true };
		const outcome = await syncer.restoreAttachmentFromRecord(
			'rec1',
			{ 附件: [{ name: 'pic.png', file_token: 't1' }] },
			'pic', 'png', 'Notes', skipConfig
		);
		assert.equal(outcome.skipped, 1);
		assert.equal(calls.length, 0);
	} finally {
		restore();
	}
});
