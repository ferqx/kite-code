import { skillKnowledgeSourceId } from '../../context';
import { privateHistoryText, textHash } from '../../execution/review-history';
import { canonicalJson } from '../../json';
import type { ReviewSkill, Store } from '../port';
import type { Json } from '../types';
import { selectedSources } from './authorization-check-user-evidence';
import { filter, selected } from './context-ranges';
import { callContextSelection } from './context-selection-operations';
import type { SqliteOperations } from './operations';
import { hash, type Row } from './operations/contracts';

type Receipt = Awaited<ReturnType<Store['readRunSkillReceipts']>>[number];
const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const parse = (value: Row[string] | undefined): Json =>
  typeof value === 'string' ? JSON.parse(value) : null;

/** A visible receipt can establish that a skill was read, not that its text
 * survived compaction. Only a matching sealed content digest can disclose it. */
export function projectSkillReview(
  receipts: (Receipt & { content?: string })[],
  model: Record<string, Json>,
  command: string,
): ReviewSkill[] {
  const root = canonicalJson(model.executionRoot ?? null);
  const ids = new Set(Array.isArray(model.sourceIds) ? model.sourceIds : []);
  const sources = Array.isArray(model.sources) ? model.sources.map(object) : [];
  const result = new Map<string, ReviewSkill>();
  let room = 1600;
  for (const receipt of [...receipts].reverse()) {
    const { skillId, path, version, content } = receipt;
    if (
      !/^[\w.:-]{1,128}$/.test(skillId) ||
      !/^[a-f0-9]{64}$/.test(version) ||
      (path !== undefined && (!/^[\w./-]{1,256}$/.test(path) || privateHistoryText(path))) ||
      privateHistoryText(skillId) ||
      canonicalJson(receipt.executionRoot) !== root ||
      receipt.recordedSourceId !== skillKnowledgeSourceId(skillId, path)
    )
      continue;
    const sourceId = receipt.recordedSourceId;
    if (result.has(sourceId)) continue;
    const digest = receipt.alreadyLoaded
      ? receipt.verifiedModelContentDigest
      : content && textHash(content);
    const source = !!digest && sources.some((s) => s?.id === sourceId && s.digest === digest);
    if (!source && !ids.has(receipt.executionId)) continue;
    const item: ReviewSkill = {
      skillId,
      version,
      ...(path === undefined ? {} : { resource: path }),
      source: source ? 'verified_skill_source' : 'selected_skill_receipt',
    };
    // Do not disclose unrelated or private text. Match only literal skill IDs
    // or referenced script/resource names in the exact proposed command.
    const references = content?.match(/[\w.-]+\.(?:py|sh|js|mjs|cjs|ps1|rb|exe)\b/g) ?? [];
    const matched = [...(path ? [path] : []), ...references, skillId].filter((s) =>
      command.includes(s),
    );
    if (
      source &&
      !receipt.alreadyLoaded &&
      content &&
      matched.length &&
      !privateHistoryText(content.replace(/```[^\S\r\n]*(?:[A-Za-z0-9_-]+)?(?=\r?$)/gm, ''))
    ) {
      if (!privateHistoryText(content) && JSON.stringify(content).length <= room) {
        item.guidance = content;
      } else {
        // Preserve a whole, contiguous, numbered excerpt, not a truncated
        // document presented as complete. Prefer a concrete resource match.
        const lines = content.split('\n');
        const line = matched
          .map((word) => lines.findIndex((text) => text.includes(word)))
          .find((index) => index >= 0);
        if (line !== undefined) {
          for (const padding of [2, 0]) {
            const start = Math.max(0, line - padding);
            const end = Math.min(lines.length, line + padding + 1);
            const text = lines.slice(start, end).join('\n');
            if (!privateHistoryText(text) && JSON.stringify(text).length <= room) {
              item.guidance = text;
              item.guidanceExcerpt = { startLine: start + 1, endLine: end };
              break;
            }
          }
        }
      }
      if (item.guidance) room -= JSON.stringify(item.guidance).length;
    }
    result.set(sourceId, item);
    if (result.size === 6) break;
  }
  return [...result.values()].reverse();
}

/** Read the same native Skill receipt index used by model context assembly.
 * No filesystem discovery, reload, or additional model request. */
export function skillReviewContext(db: SqliteOperations, job: Row) {
  if (job.kind !== 'job' || job.adapter_id !== 'shell.command' || !job.parent_execution_id) return;
  const target = db.row(
    `SELECT * FROM execution WHERE id=? AND kind='tool'
     AND adapter_id IN ('shell.execute','shell.launch') AND definition_version='1'
     AND (? IS NULL OR run_id=?) AND session_id=? AND origin_store_id=? AND root_work_command_id=?
     AND root_work_seq=? AND root_session_id=?
     AND json_extract(intent_json,'$.command')=json_extract(?,'$.command')`,
    job.parent_execution_id,
    job.run_id!,
    job.run_id!,
    job.session_id!,
    job.origin_store_id!,
    job.root_work_command_id!,
    job.root_work_seq!,
    job.root_session_id!,
    job.intent_json!,
  );
  if (!target) return;
  const issuing = selectedSources(db, target);
  const model = issuing?.model;
  const source = model && object(parse(model.decision_source_json));
  if (!model || !source || source.kind !== 'model_request' || !model.dispatched) return;
  const session = db.row(
    `SELECT s.id,s.context_selection_id FROM session s JOIN run r ON
     r.session_id=s.id AND r.context_selection_id=s.context_selection_id
     WHERE s.id=? AND r.id=?`,
    model.session_id!,
    model.run_id!,
  );
  if (!session) return;
  const selection = filter(selected(db, session), 'm.seq');
  const anchor = db.row(
    `SELECT m.seq FROM message m WHERE m.session_id=? AND m.run_id=? AND m.role='assistant'
     AND m.status='complete' AND m.fork_source_message_id IS NULL AND ${selection.sql}
     AND json_extract(m.source_json,'$.sourceIds')=json_array(?)`,
    model.session_id!,
    model.run_id!,
    ...selection.args,
    model.id!,
  );
  if (!anchor || BigInt(anchor.seq!) < 1n) return;
  const receipts = callContextSelection(
    db,
    'readRunSkillReceipts',
    [
      {
        expectedStoreId: String(model.origin_store_id),
        sessionId: String(model.session_id),
        subjectId: String(model.subject_id),
        selectionId: String(session.context_selection_id),
        runId: String(model.run_id),
        upperSeq: String(BigInt(anchor.seq!) - 1n),
      } satisfies Parameters<Store['readRunSkillReceipts']>[0],
    ],
    true,
  ) as Receipt[];
  const material = receipts.flatMap((r) => {
    const row = db.row(
      `SELECT json_extract(e.result_json,'$.content') AS content
       FROM execution e JOIN message m ON m.id=? AND m.run_id=e.run_id AND m.session_id=e.session_id
       WHERE e.id=? AND e.completed_cursor<? AND e.cancel_requested=0
       AND json_type(e.result_json,'$.modelContent') IS NULL
       AND json_extract(m.source_json,'$.content')=json_extract(e.result_json,'$.content')`,
      r.messageId,
      r.executionId,
      model.completed_cursor!,
    );
    return row
      ? [{ ...r, ...(typeof row.content === 'string' ? { content: row.content } : {}) }]
      : [];
  });
  const command = object(parse(job.intent_json))?.command;
  if (typeof command !== 'string') return;
  const skills = projectSkillReview(material, source, command);
  return skills.length ? { skills, witness: hash([String(model.id), skills]) } : undefined;
}
