// main.ts 中的所有 interface 声明被移动到此文件

/** 单个获取源可覆盖的列名（九项，逐源可配）。 */
export interface FieldNames {
	title?: string;
	md?: string;
	subFolder?: string;
	extension?: string;
	updatedTime?: string;
	attachment?: string;
	chunks?: string;
	size?: string;
	hash?: string;
}

/** 解析后的九项列名，全部为非空字符串。 */
export interface ResolvedFieldNames {
	title: string;
	md: string;
	subFolder: string;
	extension: string;
	updatedTime: string;
	attachment: string;
	chunks: string;
	size: string;
	hash: string;
}

/** 逐获取源的附件下载配置（默认关）。 */
export interface AttachmentSyncConfig {
	enabled: boolean;
	fieldNames?: FieldNames;
	attachmentField?: string;
	skipDownload?: boolean;
}

/** 解析后的附件配置：调用方无需再判空。 */
export interface ResolvedAttachmentConfig {
	enabled: boolean;
	skipDownload: boolean;
	fieldNames: ResolvedFieldNames;
}

// 单个获取源设置项
export interface FetchSourceSetting {
	name: string;
	url: string;
	appID: string;
	appSecret: string;
	path: string;
	id?: string;
	willExport: boolean;
	fieldNames?: FieldNames;
	attachmentSync?: AttachmentSyncConfig;
}

// 插件整体设置
export interface ObFeishuFetcherSettings {
	fetchSources: FetchSourceSetting[];
}

export interface FeishuIds {
	baseId: string;
	tableId: string;
	viewId: string;
}

export interface RecordFields {
	[key: string]: unknown;
	Title?: string;
	MD?: string;
	SubFolder?: string;
	UpdatedIn?: number;
}

/** 表格记录：保留 record_id → id，供 extra 构造与写盘链路透传。 */
export interface FeishuRecord {
	id?: string;
	fields: RecordFields;
}

/** 飞书附件格的一项（文件名键是 name，不是 filename）。 */
export interface FeishuAttachment {
	file_token?: string;
	name?: string;
	url?: string;
}

export interface DateFilterOption {
	id: string;
	name: string;
	value: number;
}
