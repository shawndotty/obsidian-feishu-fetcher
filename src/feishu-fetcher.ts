import { App, Vault, Notice, normalizePath } from "obsidian";
import {
	FetchSourceSetting,
	FeishuAttachment,
	FeishuIds,
	RecordFields,
	FeishuRecord,
	DateFilterOption,
	ResolvedAttachmentConfig,
} from "./types";
import { t } from "./lang/helpers";
import { DateFilterSuggester } from "./suggesters";
import { resolveAttachmentConfig } from "./attachment-fields";
import {
	AttachmentSyncer,
	AttachmentVault,
	isPathUnder,
	sanitizeExternalPath,
	splitBaseAndExt,
} from "./attachment-sync";
import {
	buildAttachmentExtra,
	FeishuSchemaFetcher,
} from "./feishu-schema";

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object";
}

class FeishuFetcher {
	private appID: string;
	private appSecret: string;
	apiUrlRoot: string;
	dataBaseIDs: FeishuIds;
	apiToken: string;
	app: App;
	vault: Vault;

	constructor(
		private readonly fetchSource: FetchSourceSetting,
		app: App
	) {
		this.appID = fetchSource.appID;
		this.appSecret = fetchSource.appSecret;
		this.app = app;
		this.vault = app.vault;
		this.dataBaseIDs = this.extractFeishuIds(fetchSource.url);
		this.apiUrlRoot = `https://open.feishu.cn/open-apis/bitable/v1/`;
	}

	extractFeishuIds(url: string): FeishuIds {
		try {
			const urlObj = new URL(url);

			return {
				baseId: urlObj.pathname.split("/").pop() || "",
				tableId: new URLSearchParams(urlObj.search).get("table") || "",
				viewId: new URLSearchParams(urlObj.search).get("view") || "",
			};
		} catch (error) {
			console.error("URL解析错误:", error);
			return { baseId: "", tableId: "", viewId: "" };
		}
	}

	makeApiUrl(feishuIds: FeishuIds): string {
		return `${this.apiUrlRoot}apps/${feishuIds.baseId}/tables/${feishuIds.tableId}/records/search`;
	}

	async setNewApiToken() {
		this.apiToken = await this.getNewApiToken();
	}

	async getNewApiToken(): Promise<string> {
		const url =
			"https://open.feishu.cn/open-apis/auth/v3/app_access_token/internal/";
		try {
			const response = await fetch(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					app_id: this.appID,
					app_secret: this.appSecret,
				}),
			});
			const data = await response.json();
			return data.app_access_token || "";
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error));
			return "";
		}
	}

	private uniqueNonEmpty(values: Array<string | undefined>): string[] {
		const result: string[] = [];
		for (const value of values) {
			if (value && result.indexOf(value) === -1) result.push(value);
		}
		return result;
	}

	async fetchData(
		config: ResolvedAttachmentConfig = resolveAttachmentConfig(
			this.fetchSource
		)
	): Promise<FeishuRecord[]> {
		const suggester = new DateFilterSuggester(this.app);
		const dateFilterOption = await new Promise<DateFilterOption>((resolve) => {
			suggester.onChooseItem = (item) => {
				resolve(item);
				return item;
			};
			suggester.open();
		});
		const url = this.makeApiUrl(this.dataBaseIDs);
		const names = config.fieldNames;

		// 未开附件时逐字保留现状的三列 + 服务端 UpdatedIn 过滤，零回归；
		// 附件源按脚本口径请求基础五列 + 附件四列，且不生成服务端日期过滤。
		const baseFields = config.enabled
			? this.uniqueNonEmpty([
					names.title,
					names.md,
					names.subFolder,
					names.extension,
					names.updatedTime,
			])
			: this.uniqueNonEmpty([names.title, names.md, names.subFolder]);
		const fieldNames = config.enabled
			? this.uniqueNonEmpty([
					...baseFields,
					names.attachment,
					names.chunks,
					names.size,
					names.hash,
			])
			: baseFields;

		const request: {
			view_id: string;
			field_names: string[];
			filter?: unknown;
		} = {
			view_id: this.dataBaseIDs.viewId,
			field_names: fieldNames,
		};
		if (!config.enabled) {
			request.filter = {
				conditions: [
					{
						field_name: names.updatedTime,
						operator: "isLessEqual",
						value: [dateFilterOption.value.toString()],
					},
				],
				conjunction: "and",
			};
		}

		const records = await this.getAllRecordsFromTable(url, request);
		return records;
	}

	/** 外部字段进文件系统前的边界校验，返回源根目录 + 已清洗的 SubFolder。 */
	private resolveFolderPath(
		note: RecordFields,
		config: ResolvedAttachmentConfig,
		directoryRootPath: string
	): string {
		const rawSub = (note as Record<string, unknown>)[config.fieldNames.subFolder];
		const safeSub = sanitizeExternalPath(rawSub);
		const folderPath = directoryRootPath + (safeSub ? `/${safeSub}` : "");
		return isPathUnder(folderPath, directoryRootPath)
			? folderPath
			: directoryRootPath;
	}

	async createOrUpdateNotesInOBFromSourceTable(
		fetchSource: FetchSourceSetting
	): Promise<void> {
		const directoryRootPath = fetchSource.path;
		const config = resolveAttachmentConfig(this.fetchSource);
		const names = config.fieldNames;
		let notesToCreateOrUpdate: FeishuRecord[] = await this.fetchData(config);

		const schemaFetcher = new FeishuSchemaFetcher(this.apiUrlRoot);
		const { baseId, tableId } = this.dataBaseIDs;
		const buildExtra = async (
			recordId: string,
			fieldName: string,
			fileTokens: string[],
			attachments: FeishuAttachment[]
		): Promise<string | null> => {
			const schema = await schemaFetcher.fetchTableSchema(
				this.apiToken,
				baseId,
				tableId
			);
			return buildAttachmentExtra(
				{
					tableId,
					recordId,
					attachmentField: fieldName,
					schema,
					schemaError: schemaFetcher.lastError,
					attachments,
				},
				fileTokens
			);
		};
		const syncer = config.enabled
			? new AttachmentSyncer(this.vault as unknown as AttachmentVault, {
					apiUrlRoot: this.apiUrlRoot,
					getToken: () => this.apiToken,
					buildExtra,
			})
			: null;

		new Notice(
			t("There are {{count}} files needed to be updated or created.", {
				count: notesToCreateOrUpdate.length.toString(),
			})
		);

		while (notesToCreateOrUpdate.length > 0) {
			const toDealNotes = notesToCreateOrUpdate.slice(0, 10);
			for (const record of toDealNotes) {
				const note = record.fields;
				const titleValue = note[names.title];
				const validFileName = this.convertToValidFileName(
					typeof titleValue === "string"
						? titleValue
						: String(titleValue ?? "")
				);
				const folderPath = this.resolveFolderPath(
					note,
					config,
					directoryRootPath
				);
				await this.createPathIfNeeded(folderPath);

				const attachments = (note as Record<string, unknown>)[
					names.attachment
				];
				const extensionValue = (note as Record<string, unknown>)[
					names.extension
				];
				let extension =
					typeof extensionValue === "string" ? extensionValue : "";
				if (!extension && Array.isArray(attachments) && attachments.length) {
					const first = attachments[0] as FeishuAttachment;
					if (first && first.name) {
						extension = splitBaseAndExt(first.name)[1];
					}
				}

				if (
					syncer &&
					Array.isArray(attachments) &&
					attachments.length &&
					extension &&
					extension !== "md"
				) {
					await syncer.restoreAttachmentFromRecord(
						record.id || "",
						note,
						validFileName,
						extension,
						folderPath,
						config
					);
					continue;
				}

				// .md 分支：未开附件时列名/取数字段与写盘口径逐字保留现状。
				const noteExtension =
					names.extension in note && extension ? extension : "md";
				const notePath = `${folderPath}/${validFileName}.${noteExtension}`;
				const noteExists = await this.vault.adapter.exists(notePath);
				const contentValue = note[names.md];
				const noteContent =
					typeof contentValue === "string" ? contentValue : "";
				if (!noteExists) {
					await this.vault.create(notePath, noteContent);
				} else if (noteExists && notePath.startsWith(".")) {
					await this.vault.adapter
						.write(notePath, noteContent)
						.catch((r: unknown) => {
							new Notice(
								t("Failed to write file: {{error}}", {
									error: String(r),
								})
							);
						});
				} else {
					const file = this.app.vault.getFileByPath(notePath);
					if (file) {
						await this.vault.modify(file, noteContent);
						await new Promise((r) => setTimeout(r, 100)); // 等待元数据更新
					}
				}
			}

			notesToCreateOrUpdate = notesToCreateOrUpdate.slice(10);
			if (notesToCreateOrUpdate.length) {
				new Notice(
					t("There are {{count}} files needed to be processed.", {
						count: notesToCreateOrUpdate.length.toString(),
					})
				);
			} else {
				new Notice(t("All Finished."));
			}
		}
	}

	convertToValidFileName(fileName: string): string {
		return fileName.replace(/[/|\\:'"()（）{}<>.*]/g, "-").trim();
	}

	async createPathIfNeeded(folderPath: string): Promise<void> {
		const directoryExists = await this.vault.adapter.exists(folderPath);
		if (!directoryExists) {
			await this.vault.createFolder(normalizePath(folderPath));
		}
	}

	/** 原生 fetch 统一全链路；连续失败 3 次即退出，杜绝死循环。 */
	async getAllRecordsFromTable(
		url: string,
		request: Record<string, unknown>
	): Promise<FeishuRecord[]> {
		let records: FeishuRecord[] = [];
		let hasMore = false;
		let consecutiveFailures = 0;
		await this.setNewApiToken();

		do {
			try {
				const response = await fetch(url, {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Authorization: "Bearer " + this.apiToken,
					},
					body: JSON.stringify(request),
				});
				const result = await response.json();
				if (!response.ok || result.error) {
					consecutiveFailures += 1;
					new Notice(
						result.error && result.error.message
							? result.error.message
							: `HTTP ${response.status}`
					);
					if (consecutiveFailures >= 3) {
						new Notice(t("Fetch failed 3 times, aborted."));
						break;
					}
					hasMore = true; // 连续失败上限内继续重试
					continue;
				}
				consecutiveFailures = 0;
				const items = (result.data && result.data.items) || [];
				records = records.concat(items);
				hasMore = Boolean(result.data && result.data.has_more);
			} catch (error) {
				consecutiveFailures += 1;
				new Notice(
					error instanceof Error ? error.message : String(error)
				);
				if (consecutiveFailures >= 3) {
					new Notice(t("Fetch failed 3 times, aborted."));
					break;
				}
				hasMore = true; // 连续失败上限内继续重试
			}
		} while (hasMore);

		return this.reformatRecords(records);
	}

	/** 展平 text 字段，并把 record_id 映射为 id（extra 构造强依赖）。 */
	reformatRecords(records: unknown[]): FeishuRecord[] {
		if (!Array.isArray(records) || records.length === 0) {
			return [];
		}
		const result: FeishuRecord[] = [];
		for (const raw of records) {
			if (!isObject(raw)) continue;
			const record = raw as {
				id?: string;
				record_id?: string;
				fields?: RecordFields;
			};
			if (!record.id && record.record_id) record.id = record.record_id;
			const fields = record.fields;
			if (fields) {
				for (const [key, value] of Object.entries(fields)) {
					if (
						Array.isArray(value) &&
						value.length > 0 &&
						isObject(value[0]) &&
						value[0].type === "text"
					) {
						fields[key] = value[0].text;
					} else if (
						isObject(value) &&
						value.type === 1 &&
						Array.isArray(value.value) &&
						value.value.length > 0 &&
						isObject(value.value[0]) &&
						"text" in value.value[0]
					) {
						fields[key] = value.value[0].text;
					}
				}
			}
			result.push(record as FeishuRecord);
		}
		return result;
	}
}

export default FeishuFetcher;
