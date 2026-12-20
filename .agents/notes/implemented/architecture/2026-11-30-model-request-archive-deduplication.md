# Agent Note: Lossless storage of repeated model request content

Status: implemented

## Problem

A separate canonical JSON blob for each model request saved the same Base64 images and accumulated history again when the request ID changed. One desktop debugging run generated 3.19 GiB of private model-body blobs in 29 minutes. Whole-object SHA deduplication treated these as distinct objects. The original request digest also serves as evidence for historical reads and execution receipts.

## Decision

[Model-body storage](../../../../packages/agent/src/model-body/README.md) keeps each original logical body address and length. Its ordered physical layout can reuse exact binary images already present in the Profile and content-defined blocks of canonical text. The original body and parts each undergo SHA and length checks. `ModelBodyReference` and the model request protocol continue to identify the original logical bytes.

[Offline compaction](../../../../packages/agent/src/maintenance/README.md#模型请求归档的分批回收) installs each verified layout before it releases the original raw file. Profile exclusivity and repeatable inspection protect the transition. Any remaining physical consumer keeps the original file. Backup, restore and GC share the retained archive layout and physical media reachability.

## Alternatives considered

- Whole-request compression reduces encoding overhead, while each new request still creates another copy of the image and repeated context.
- Rebuilding prior requests from current message state would make stored evidence depend on later edits, context choices and attachment availability.
- Rewriting old reference hashes and receipts would change the logical input identity across saved execution and trajectory records.

## Consequences

Readers can reconstruct the exact original request independently of later history. A prior binary must understand the new Core schema to open a converted Profile. Tool media, published file paths and the public wire format continue to use their existing representations.
