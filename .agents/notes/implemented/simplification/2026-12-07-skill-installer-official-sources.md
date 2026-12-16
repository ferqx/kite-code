# Agent Note: Skill discovery through official upstream directories

Status: implemented

The upstream discovery decision remains current. [Conversation installation](../feature/2026-12-11-skill-installer-in-conversation.md) supersedes the market and settings handoff for Desktop installation requests made through this skill.

## Problem

The initial `skill-installer` workflow offered a fixed set of frontend skills. The user asked Kite to guide the model toward established skill catalogues instead of maintaining a fixed list.

## Decision

Keep upstream discovery instructions in the built-in `skill-installer` document. The model uses the network tools already available to check the official directories and report the candidates it can verify. Kite's existing market and settings flows handle installation and local import.

## Alternatives considered

- Maintain a fixed frontend set in the host. This would make Kite responsible for choosing and updating the set.
- Add a separate official-catalogue tool and a dedicated install tool. The requested workflow uses the skill document and existing capabilities.

## Consequences

Recommendations follow the current upstream directories. If a directory cannot be read, the model can report that and point to the official source. [Skill document](../../../../packages/agent/assets/skills/skill-installer/SKILL.md) · [Product help](../../../../docs/handbook/clients/desktop/README.md#插件)
