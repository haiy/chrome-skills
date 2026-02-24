#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SKILL_NAMES=("xueqiu-crawl-ops" "clash-verge-proxy-ops")
CLAUDE_COMMAND_FILES=("xueqiu-crawl.md" "clash-proxy.md")
CLAUDE_AGENT_FILES=("xueqiu-crawl-ops.md" "clash-verge-proxy-ops.md")

CODEX_HOME_DIR="${CODEX_HOME:-$HOME/.codex}"
CODEX_SKILLS_DIR="$CODEX_HOME_DIR/skills"
OPENCLAW_SKILLS_DIR="$HOME/.openclaw/workspace/skills"
CLAUDE_COMMANDS_DIR="$HOME/.claude/commands"
CLAUDE_AGENTS_DIR="$HOME/.claude/agents"

mkdir -p "$CODEX_SKILLS_DIR"
mkdir -p "$OPENCLAW_SKILLS_DIR"
mkdir -p "$CLAUDE_COMMANDS_DIR"
mkdir -p "$CLAUDE_AGENTS_DIR"

for SKILL_NAME in "${SKILL_NAMES[@]}"; do
  CODEX_TARGET="$CODEX_SKILLS_DIR/$SKILL_NAME"
  OPENCLAW_TARGET="$OPENCLAW_SKILLS_DIR/$SKILL_NAME"

  rm -rf "$CODEX_TARGET"
  cp -R "$ROOT_DIR/skills/$SKILL_NAME" "$CODEX_TARGET"

  rm -rf "$OPENCLAW_TARGET"
  cp -R "$ROOT_DIR/.openclaw/skills/$SKILL_NAME" "$OPENCLAW_TARGET"
done

for file in "${CLAUDE_COMMAND_FILES[@]}"; do
  cp "$ROOT_DIR/.claude/commands/$file" "$CLAUDE_COMMANDS_DIR/$file"
done

for file in "${CLAUDE_AGENT_FILES[@]}"; do
  cp "$ROOT_DIR/.claude/agents/$file" "$CLAUDE_AGENTS_DIR/$file"
done

echo "Installed skills:"
for SKILL_NAME in "${SKILL_NAMES[@]}"; do
  echo "- Codex   -> $CODEX_SKILLS_DIR/$SKILL_NAME"
  echo "- OpenClaw-> $OPENCLAW_SKILLS_DIR/$SKILL_NAME"
done
for file in "${CLAUDE_COMMAND_FILES[@]}"; do
  echo "- Claude command -> $CLAUDE_COMMANDS_DIR/$file"
done
for file in "${CLAUDE_AGENT_FILES[@]}"; do
  echo "- Claude agent   -> $CLAUDE_AGENTS_DIR/$file"
done
