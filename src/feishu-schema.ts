/**
 * 飞书特有：表 schema（字段名 → field_id）与下载用的 bitablePerm extra。
 *
 * 事实源：`0-辅助/IOTO/Scripts/IOTOFeishuDB.js:96-169`（schema 端点与缓存）
 * 与 `IOTOFeishuSyncer.js:591-634`（extra 构造与缺 field_id 降级）。
 * 全链路只用原生 fetch（JSON 用 response.json()，不与 requestUrl 混用）。
 */
import { Notice } from "obsidian";
import { t } from "./lang/helpers";
import type { FeishuAttachment } from "./types";

export interface TableSchema {
	tableId: string;
	names: Set<string>;
	types: Map<string, string>;
	ids: Map<string, string>;
}

/** 按 baseId:tableId 缓存 schema；失败留 lastError，不静默降级成「无列」。 */
export class FeishuSchemaFetcher {
	private cache = new Map<string, TableSchema>();
	lastError = "";

	constructor(private readonly apiUrlRoot: string) {}

	async fetchTableSchema(
		appToken: string,
		baseId: string,
		tableId: string
	): Promise<TableSchema | null> {
		const cacheKey = `${baseId}:${tableId}`;
		if (this.lastError) this.cache.delete(cacheKey);
		const cached = this.cache.get(cacheKey);
		if (cached) return cached;
		if (!appToken || !baseId || !tableId) {
			this.lastError = "fetchTableSchema: missing app_token / base_id / table_id";
			return null;
		}

		const schema: TableSchema = {
			tableId,
			names: new Set<string>(),
			types: new Map<string, string>(),
			ids: new Map<string, string>(),
		};
		let pageToken = "";
		try {
			do {
				const separator = pageToken ? "&" : "?";
				const url =
					`${this.apiUrlRoot}apps/${baseId}/tables/${tableId}/fields${separator}page_size=100` +
					(pageToken ? `&page_token=${encodeURIComponent(pageToken)}` : "");
				const response = await fetch(url, {
					method: "GET",
					headers: { Authorization: `Bearer ${appToken}` },
				});
				const payload = await response.json();
				if (!response.ok || payload.code !== 0) {
					const detail =
						typeof payload.msg === "string"
							? payload.msg
							: typeof payload.error === "string"
							? payload.error
							: `HTTP ${response.status}`;
					this.lastError = `fetchTableSchema: ${detail}`;
					return null;
				}
				const fields = (payload.data && payload.data.items) || [];
				for (const field of fields) {
					if (!field || !field.field_name) continue;
					schema.names.add(field.field_name);
					schema.types.set(field.field_name, field.type);
					if (field.field_id) {
						schema.ids.set(field.field_name, field.field_id);
					}
				}
				pageToken = (payload.data && payload.data.page_token) || "";
			} while (pageToken);
			this.lastError = "";
			this.cache.set(cacheKey, schema);
			return schema;
		} catch (error) {
			this.lastError = `fetchTableSchema: ${
				error instanceof Error ? error.message : String(error)
			}`;
			console.error(this.lastError);
			return null;
		}
	}
}

export interface BuildExtraContext {
	tableId: string;
	recordId: string;
	attachmentField: string;
	schema: TableSchema | null;
	schemaError?: string;
	attachments: FeishuAttachment[];
}

/**
 * 拼 encodeURIComponent(JSON.stringify(extra))。
 * 缺 field_id：附件自带 url 全有→告警降级（返回 null，调用方用 url）；
 * 否则同样返回 null 但报 error，上层不得补发不带 extra 的请求掩盖问题。
 */
export function buildAttachmentExtra(
	ctx: BuildExtraContext,
	fileTokens: string[]
): string | null {
	if (!ctx.tableId || !ctx.recordId || !ctx.attachmentField) {
		new Notice(
			t("Feishu attachment extra requires tableId / recordId / attachmentField")
		);
		return null;
	}
	const fieldId = ctx.schema && ctx.schema.ids.get(ctx.attachmentField);
	if (!fieldId) {
		const allHaveUrl =
			ctx.attachments.length > 0 &&
			ctx.attachments.every((item) => Boolean(item.url));
		const message =
			t("Feishu attachment field id not found: ") +
			ctx.attachmentField +
			` (table=${ctx.tableId})` +
			(ctx.schemaError ? ` — ${ctx.schemaError}` : "");
		new Notice(
			allHaveUrl
				? `${message} — ${t("Attachment fallback to url")}`
				: message
		);
		return null;
	}
	const extra = {
		bitablePerm: {
			tableId: ctx.tableId,
			attachments: { [fieldId]: { [ctx.recordId]: fileTokens } },
		},
	};
	return encodeURIComponent(JSON.stringify(extra));
}
