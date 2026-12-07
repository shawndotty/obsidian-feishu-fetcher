/**
 * 列名映射与逐源附件配置的纯函数用例。
 * 重点：九列全部本地化（纠 Airtable「元信息三列固定英文」的假设）、默认关、
 * 导入/导出/复制往返不丢配置。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, {
	moduleCache: false,
	alias: { obsidian: new URL('./stubs/obsidian.mjs', import.meta.url).pathname },
});
const {
	DEFAULT_FIELD_NAMES,
	FIELD_PRESETS,
	FIELD_PRESET_NAMES,
	resolveFieldNames,
	resolveAttachmentConfig,
	setAttachmentEnabled,
	setAttachmentSkipDownload,
	setFieldName,
	setFieldPreset,
	setAttachmentField,
} = await jiti.import('../src/attachment-fields.ts');

const source = {
	name: 'Demo',
	url: '',
	appID: '',
	appSecret: '',
	path: '',
	willExport: true,
};

test('三套预设齐全，九列全部配置且无空值', () => {
	assert.deepEqual(FIELD_PRESET_NAMES, ['IOTO-英文', 'IOTO-简中', 'IOTO-繁中']);
	for (const preset of Object.values(FIELD_PRESETS)) {
		assert.equal(Object.keys(preset).length, 9);
		for (const value of Object.values(preset)) {
			assert.ok(typeof value === 'string' && value.length > 0);
		}
	}
});

test('简中预设的 chunks/size/hash 是本地化列名（头号风险点）', () => {
	const zh = FIELD_PRESETS['IOTO-简中'];
	assert.equal(zh.chunks, '附件分片数');
	assert.equal(zh.size, '附件大小');
	assert.equal(zh.hash, '附件哈希');
	assert.equal(zh.attachment, '附件');
	assert.equal(zh.updatedTime, '更新时间');
});

test('繁中预设的 chunks/size/hash 是本地化列名', () => {
	const tw = FIELD_PRESETS['IOTO-繁中'];
	assert.equal(tw.chunks, '附件分片數');
	assert.equal(tw.size, '附件大小');
	assert.equal(tw.hash, '附件雜湊');
});

test('英文预设与脚本口径一致（updatedTime=UpdatedTime）', () => {
	assert.deepEqual(FIELD_PRESETS['IOTO-英文'], {
		title: 'Title',
		md: 'MD',
		subFolder: 'SubFolder',
		extension: 'Extension',
		updatedTime: 'UpdatedTime',
		attachment: 'Attachment',
		chunks: 'AttachmentChunks',
		size: 'AttachmentSize',
		hash: 'AttachmentHash',
	});
});

test('缺省列名保持现有源的 UpdatedIn 过滤口径', () => {
	assert.deepEqual(resolveFieldNames(null), DEFAULT_FIELD_NAMES);
	assert.equal(resolveFieldNames(null).updatedTime, 'UpdatedIn');
});

test('resolveFieldNames 只接受默认键白名单，忽略残留键', () => {
	const result = resolveFieldNames({
		...source,
		fieldNames: { title: '标题', preset: 'IOTO-简中', folder: 'x' },
	});
	assert.equal(result.title, '标题');
	assert.equal(result.md, 'MD');
	assert.equal(Object.keys(result).length, 9);
});

test('attachmentSync.fieldNames 与 attachmentField 覆盖顶层 fieldNames', () => {
	const result = resolveFieldNames({
		...source,
		fieldNames: { attachment: '附件' },
		attachmentSync: {
			enabled: true,
			fieldNames: { chunk: '分片' },
			attachmentField: '附件格',
		},
	});
	assert.equal(result.attachment, '附件格');
});

test('resolveAttachmentConfig 默认关且返回默认九列', () => {
	const config = resolveAttachmentConfig(source);
	assert.equal(config.enabled, false);
	assert.equal(config.skipDownload, false);
	assert.deepEqual(config.fieldNames, DEFAULT_FIELD_NAMES);
});

test('不可变更新：开关/列名/预设都不改原对象', () => {
	const enabled = setAttachmentEnabled(source, true);
	assert.equal(enabled.attachmentSync.enabled, true);
	assert.equal(source.attachmentSync, undefined);

	const withSkip = setAttachmentSkipDownload(enabled, true);
	assert.equal(withSkip.attachmentSync.skipDownload, true);
	assert.equal(enabled.attachmentSync.skipDownload, undefined);

	const renamed = setFieldName(withSkip, 'chunks', '分片数');
	assert.equal(renamed.fieldNames.chunks, '分片数');
	assert.equal(withSkip.fieldNames, undefined);

	const preset = setFieldPreset(renamed, 'IOTO-简中');
	assert.equal(preset.fieldNames.chunks, '附件分片数');

	const field = setAttachmentField(preset, '自定义附件');
	assert.equal(field.attachmentSync.attachmentField, '自定义附件');
	assert.equal(resolveFieldNames(field).attachment, '自定义附件');
});

test('空串列名删除覆盖、回退默认', () => {
	const renamed = setFieldName(source, 'title', '标题');
	const reverted = setFieldName(renamed, 'title', '   ');
	assert.equal(resolveFieldNames(reverted).title, 'Title');
});

test('导入/导出/复制 JSON 往返不丢配置', () => {
	const original = setFieldPreset(
		setAttachmentSkipDownload(setAttachmentEnabled(source, true), true),
		'IOTO-繁中'
	);
	const roundTripped = JSON.parse(JSON.stringify(original));
	assert.deepEqual(
		resolveAttachmentConfig(roundTripped),
		resolveAttachmentConfig(original)
	);
});
