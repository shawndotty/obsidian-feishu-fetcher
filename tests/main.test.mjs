/**
 * `src/main.ts` 的用例 —— 设置的读写与命令注册/刷新。
 * 这些是插件自己的纯逻辑；真实 fetch 与写盘、Settings Tab 渲染仍走真机，不在本用例范围。
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, {
	moduleCache: false,
	alias: { obsidian: new URL('./stubs/obsidian.mjs', import.meta.url).pathname },
});
const { removedCommands } = await jiti.import('obsidian');
const ObFeishuFetcher = (await jiti.import('../src/main.ts')).default;
const { encodeBase64 } = await jiti.import('../src/utils.ts');

const manifest = { id: 'obsidian-feishu-fetcher' };

function makePlugin(loadDataResult) {
	const app = {
		commands: {
			removeCommand(id) {
				removedCommands.push(id);
			},
		},
	};
	const plugin = new ObFeishuFetcher(app, manifest);
	plugin.loadData = async () => loadDataResult;
	return plugin;
}

test('loadSettings 为缺 id 项生成 fetch-source-* 并解码 appID/appSecret', async () => {
	const plugin = makePlugin({
		fetchSources: [{
			name: 'Demo',
			url: 'https://feishu.cn/base/B',
			appID: encodeBase64('APPID_X'),
			appSecret: encodeBase64('SECRET_K'),
			path: '',
			willExport: true,
		}],
	});
	await plugin.loadSettings();
	const source = plugin.settings.fetchSources[0];
	assert.match(source.id, /^fetch-source-/);
	assert.equal(source.appID, 'APPID_X');
	assert.equal(source.appSecret, 'SECRET_K');
});

test('saveSettings 编码 appID/appSecret 且不改内存中的 settings', async () => {
	const plugin = makePlugin(null);
	plugin.settings = {
		fetchSources: [{
			name: 'Demo',
			appID: 'APPID_X',
			appSecret: 'SECRET_K',
			url: '',
			path: '',
			willExport: true,
		}],
	};
	await plugin.saveSettings();
	assert.equal(plugin.savedData.fetchSources[0].appID, encodeBase64('APPID_X'));
	assert.equal(plugin.savedData.fetchSources[0].appSecret, encodeBase64('SECRET_K'));
	assert.equal(plugin.settings.fetchSources[0].appID, 'APPID_X');
	assert.equal(plugin.settings.fetchSources[0].appSecret, 'SECRET_K');
});

test('onload 注册 open-<id> 命令，名称为 Fetch Demo', async () => {
	const plugin = makePlugin({
		fetchSources: [{
			id: 'src1', name: 'Demo', url: '', appID: '', appSecret: '', path: '', willExport: true,
		}],
	});
	await plugin.onload();
	assert.equal(plugin.commands.length, 1);
	assert.equal(plugin.commands[0].id, 'open-src1');
	assert.equal(plugin.commands[0].name, 'Fetch Demo');
});

test('refreshCommands 先用 manifest.id:open-<id> 注销旧命令再注册', async () => {
	removedCommands.length = 0;
	const plugin = makePlugin({
		fetchSources: [{
			id: 'src1', name: 'Demo', url: '', appID: '', appSecret: '', path: '', willExport: true,
		}],
	});
	await plugin.onload();
	plugin.refreshCommands();
	assert.deepEqual(removedCommands, ['obsidian-feishu-fetcher:open-src1']);
	assert.equal(plugin.commands.at(-1).id, 'open-src1');
});

test('loadData() 为 null 时落到 DEFAULT_SETTINGS', async () => {
	const plugin = makePlugin(null);
	await plugin.loadSettings();
	assert.equal(plugin.settings.fetchSources[0].name, 'Untitled');
	assert.equal(plugin.settings.fetchSources[0].url, 'https://feishu.cn/base/...');
});

test('loadSettings 为旧源补默认关的 attachmentSync', async () => {
	const plugin = makePlugin({
		fetchSources: [{
			id: 'src1', name: 'Demo', url: '', appID: '', appSecret: '', path: '', willExport: true,
		}],
	});
	await plugin.loadSettings();
	assert.deepEqual(plugin.settings.fetchSources[0].attachmentSync, { enabled: false });
});

test('saveSettings 深拷贝保留附件配置，导入/导出/复制往返不丢字段', async () => {
	const plugin = makePlugin(null);
	const source = {
		id: 'src1', name: 'Demo', appID: '', appSecret: '', url: '', path: '',
		willExport: true,
		fieldNames: { chunks: '附件分片数' },
		attachmentSync: { enabled: true, skipDownload: true, attachmentField: '附件格' },
	};
	plugin.settings = { fetchSources: [source] };
	await plugin.saveSettings();
	assert.deepEqual(plugin.savedData.fetchSources[0].fieldNames, { chunks: '附件分片数' });
	assert.deepEqual(plugin.savedData.fetchSources[0].attachmentSync, {
		enabled: true, skipDownload: true, attachmentField: '附件格',
	});
	assert.equal(plugin.settings.fetchSources[0].attachmentSync.enabled, true);
});
