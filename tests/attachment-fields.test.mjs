/**
 * 列名映射与逐源附件配置的纯函数用例。
 * 重点：默认英文 + UpdatedIn 零回归、fieldNames/attachmentField 覆盖层保留、
 * 导入/导出/复制往返不丢配置；三语预设已移除，改由用户在高级设置手填列名。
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
	resolveFieldNames,
	resolveAttachmentConfig,
	setAttachmentEnabled,
	setAttachmentSkipDownload,
	setFieldName,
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

test('手填中文列名逐项覆盖默认（替代旧三语预设的等价能力）', () => {
	const renamed = setFieldName(source, 'chunks', '附件分片数');
	assert.equal(resolveFieldNames(renamed).chunks, '附件分片数');
	assert.equal(resolveFieldNames(renamed).size, 'AttachmentSize');
});

test('attachmentSync.fieldNames 单独覆盖顶层 fieldNames', () => {
	const result = resolveFieldNames({
		...source,
		fieldNames: { title: '标题', md: 'MD-旧' },
		attachmentSync: {
			enabled: true,
			fieldNames: { md: '正文' },
		},
	});
	assert.equal(result.title, '标题');
	assert.equal(result.md, '正文');
	assert.equal(result.subFolder, 'SubFolder');
});

test('覆盖层里的空白字符串不生效，逐项回退默认', () => {
	const result = resolveFieldNames({
		...source,
		fieldNames: { title: '   ', md: '正文' },
		attachmentSync: { enabled: true, attachmentField: '  ' },
	});
	assert.equal(result.title, 'Title');
	assert.equal(result.md, '正文');
	assert.equal(result.attachment, 'Attachment');
});

test('开关与跳过下载更新保留已有的 attachmentField 子字段', () => {
	const withField = setAttachmentField(source, '附件格');
	const enabled = setAttachmentEnabled(withField, true);
	const skipped = setAttachmentSkipDownload(enabled, true);
	assert.equal(skipped.attachmentSync.attachmentField, '附件格');
	assert.equal(skipped.attachmentSync.enabled, true);
	assert.equal(skipped.attachmentSync.skipDownload, true);
});

test('resolveAttachmentConfig 默认关且返回默认九列', () => {
	const config = resolveAttachmentConfig(source);
	assert.equal(config.enabled, false);
	assert.equal(config.skipDownload, false);
	assert.deepEqual(config.fieldNames, DEFAULT_FIELD_NAMES);
});

test('不可变更新：开关/列名/附件列都不改原对象', () => {
	const enabled = setAttachmentEnabled(source, true);
	assert.equal(enabled.attachmentSync.enabled, true);
	assert.equal(source.attachmentSync, undefined);

	const withSkip = setAttachmentSkipDownload(enabled, true);
	assert.equal(withSkip.attachmentSync.skipDownload, true);
	assert.equal(enabled.attachmentSync.skipDownload, undefined);

	const renamed = setFieldName(withSkip, 'chunks', '附件分片数');
	assert.equal(renamed.fieldNames.chunks, '附件分片数');
	assert.equal(withSkip.fieldNames, undefined);

	const field = setAttachmentField(renamed, '自定义附件');
	assert.equal(field.attachmentSync.attachmentField, '自定义附件');
	assert.equal(resolveFieldNames(field).attachment, '自定义附件');
});

test('空串列名删除覆盖、回退默认', () => {
	const renamed = setFieldName(source, 'title', '标题');
	const reverted = setFieldName(renamed, 'title', '   ');
	assert.equal(resolveFieldNames(reverted).title, 'Title');
});

test('导入/导出/复制 JSON 往返不丢配置', () => {
	const original = setAttachmentField(
		setFieldName(
			setAttachmentSkipDownload(setAttachmentEnabled(source, true), true),
			'title',
			'标题'
		),
		'附件'
	);
	const roundTripped = JSON.parse(JSON.stringify(original));
	assert.deepEqual(
		resolveAttachmentConfig(roundTripped),
		resolveAttachmentConfig(original)
	);
});
