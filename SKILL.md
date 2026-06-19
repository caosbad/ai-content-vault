# Skill: ai-vault

> 本地优先、git 版本化的 AI 工作产物保管库。纯 Markdown vault + 混合检索(FTS5 全文 + sqlite-vec 向量)，不依赖云/中心化 AI 提供商，一键迁移。

---

## 位置

`/home/ubuntu/projects/ai-vault`

## 快速参考

```bash
cd /home/ubuntu/projects/ai-vault

# 归档文档
npm run ai-vault -- ingest <type> <title> [选项]

# 构建搜索索引
npm run index [--rebuild] [--fts-only]

# 搜索
npm run search <query> [-k N] [--mode fts|vec|hybrid]

# 查看状态
npm run status

# 提交到 git
npm run ai-vault -- commit [message]

# 环境自检
npm run doctor
```

---

## 1. 归档文档 (ingest)

将 AI 产生的过程、文档、知识归档到 vault。

### 三种文档类型

| type | 目录 | 用途 |
|------|------|------|
| `session` | `vault/sessions/` | AI 会话过程记录：目标、步骤、决策、结果 |
| `artifact` | `vault/artifacts/` | AI 产出的交付物：文档、代码、设计、脚本 |
| `knowledge` | `vault/knowledge/` | 沉淀的长期知识：结论、事实、模式、经验教训 |

### 基本用法

```bash
# 从模板创建一个 session 记录
npm run ai-vault -- ingest session "设计本地AI知识库脚手架" --tags "ai-vault,design,local" --model claude-opus --source zcode

# 从模板创建一个 knowledge
npm run ai-vault -- ingest knowledge "向量数据库选型对比" --tags "vector,db,architecture"

# 创建一个 artifact
npm run ai-vault -- ingest artifact "SQLite扩展加载机制研究" --tags "sqlite,extension"

# 从已有文件导入(adopt)
npm run ai-vault -- ingest artifact "外部文档" -f /path/to/existing-file.md --tags "import"
```

### ingest 选项

| 选项 | 说明 |
|------|------|
| `<type>` | `session` / `artifact` / `knowledge` (必选) |
| `<title>` | 文档标题 (必选) |
| `-f, --from <file>` | 从已有文件导入内容 |
| `-t, --tags <tags>` | 逗号分隔的标签 |
| `-m, --model <model>` | 产生此内容的 AI 模型(溯源) |
| `-s, --source <source>` | 来源标识(溯源) |

### 输出文件命名

`{YYYY-MM-DD}-{slug}.md` — 自动按日期排序。例如:
```
vault/sessions/2026-06-19-设计本地ai知识库脚手架.md
```

### Frontmatter 格式

每个文件自动添加 YAML frontmatter，Obsidian/Logseq 可直接识别:

```yaml
---
id: a1b2c3d4e5f6g7h8            # 自动生成的唯一ID
type: session                     # session | artifact | knowledge
title: 设计本地AI知识库脚手架
created: 2026-06-19T10:30:00.000Z
updated: 2026-06-19T10:30:00.000Z
tags: [ai-vault, design, local]
ai_model: claude-opus
source: zcode
---
```

---

## 2. 构建搜索索引 (index)

扫描 vault 中的 Markdown 文件，建立全文索引 + 向量索引。

```bash
# 增量索引(只处理新增/变更的文件，推荐常规使用)
npm run index

# 完全重建(清除所有索引数据后从头建立)
npm run index --rebuild

# 仅全文索引(跳过向量嵌入，更快)
npm run index --fts-only
```

### 索引策略

- **全文索引 (FTS5)**: trigram 分词(ASCII 子串匹配) + LIKE 兜底(CJK 短查询)
- **向量索引 (sqlite-vec)**: 384 维嵌入(默认 transformers.js)，基于内容哈希增量更新
- **Provider 切换**: 自动检测 provider/model 变更，触发向量表重建
- **派生数据**: 索引存储在 `data/index.sqlite`(gitignored)，迁移时重建而非复制

### 首次索引注意事项

首次运行会从 HuggingFace 下载嵌入模型(约 23MB)。如果网络受限，在 `.env` 中设置镜像:
```bash
HF_ENDPOINT=https://hf-mirror.com
```

---

## 3. 搜索 (search)

混合检索支持三种模式。

```bash
# 默认混合模式(FTS + 向量融合，推荐)
npm run search "向量存储"

# 纯关键词搜索(精确匹配词项)
npm run search "sqlite" --mode fts

# 纯语义搜索(理解含义，非精确匹配)
npm run search "模型部署方式" --mode vec

# 指定返回数量
npm run search "knowledge base" -k 5
```

### 搜索模式对比

| 模式 | 原理 | 适用场景 |
|------|------|----------|
| `hybrid` (默认) | FTS 关键词 + 语义向量，RRF 融合排名 | 大多数场景，兼顾精确和语义 |
| `fts` | SQLite FTS5 trigram + LIKE | 精确关键词、标签名、文件名查找 |
| `vec` | transformers.js 嵌入 + sqlite-vec 最近邻 | 模糊语义查询、跨语言、概念匹配 |

### 搜索模式选择指南

- 查特定词 → `--mode fts` (如搜 `sqlite`, `embeddings`)
- 查概念/意图 → `--mode vec` (如搜"怎么部署模型", "存储方案对比")
- 不确定 → `--mode hybrid` (默认，两种都跑取并集)

### 中文搜索

- 3 字符及以上的中文查询走 trigram 快速路径
- 1-2 字符的中文查询自动回退 LIKE 扫描(正确但稍慢)
- 混合中英文查询(如 `local 嵌入`)自动拆分处理

---

## 4. Git 工作流

### 查看状态

```bash
npm run status
```

输出: vault 文件数量(按 type 分)、git branch、未提交的变更文件列表。

### 提交变更

```bash
# 自动生成消息
npm run ai-vault -- commit

# 自定义消息
npm run ai-vault -- commit "feat: 添加向量数据库选型知识"

# 多行消息
npm run ai-vault -- commit "feat: xxx

详细描述变更内容"
```

`commit` 自动 stage: `vault/` + `src/` + `scripts/` + `bootstrap.sh` + 配置文件。

---

## 5. 环境自检 (doctor)

```bash
npm run doctor
```

检查 8 项: Node 版本、git、npm 依赖、dev 工具链、.env 配置、vault 内容、索引数据库、git 仓库状态。

---

## 6. 迁移到新机器

从一台机器(云服务器/本地电脑)迁移到另一台:

```bash
git clone <your-repo> ai-vault && cd ai-vault
./bootstrap.sh          # 检查 Node → 装依赖 → 建目录 → 配置 .env → (可选)拉起 docker 服务
npm run index           # 从 vault/ 中的 Markdown 重建搜索索引
```

bootstrap.sh 是幂等的，可安全重复运行。

---

## 7. 配置 (.env)

从 `.env.example` 复制:
```bash
cp .env.example .env
```

### 关键配置项

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `VAULT_DIR` | `./vault` | vault 目录路径 |
| `INDEX_DB` | `./data/index.sqlite` | 索引数据库路径 |
| `EMBED_PROVIDER` | `transformers` | 嵌入提供者: `transformers` / `ollama` |
| `TRANSFORMERS_MODEL` | `Xenova/all-MiniLM-L6-v2` | transformers.js 模型 ID |
| `HF_ENDPOINT` | _(空)_ | HuggingFace 镜像(受限网络时设为 `https://hf-mirror.com`) |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama 地址(仅 `EMBED_PROVIDER=ollama` 时) |
| `OLLAMA_EMBED_MODEL` | `nomic-embed-text` | Ollama 嵌入模型 |
| `SEARCH_TOP_K` | `8` | 默认搜索结果数 |
| `SEARCH_MIN_SCORE` | `0.15` | 最低相似度阈值 |

### 切换嵌入提供者

```bash
# 切换到 Ollama(需 Ollama 已运行)
# .env:
EMBED_PROVIDER=ollama
OLLAMA_URL=http://127.0.0.1:11434
OLLAMA_EMBED_MODEL=nomic-embed-text
```

下次 `npm run index` 会自动检测变更并重建向量表，FTS 索引不受影响。

---

## 8. Vault 结构

```
vault/
├── sessions/          # AI 会话过程记录
├── artifacts/         # AI 产出的文档/结果
├── knowledge/         # 沉淀的长期知识
└── templates/         # 三种文档模板(可自定义)
    ├── session.md
    ├── artifact.md
    └── knowledge.md
```

**Obsidian / Logseq 用户**: 直接用笔记工具打开 `vault/` 目录作为 vault，所有 frontmatter 和 wikilink 都原生兼容。

---

## 9. 典型工作流

### 记录一次 AI 协作会话

```bash
# 1. 会话结束后，归档过程
npm run ai-vault -- ingest session "用AI重构用户认证模块" \
  --tags "auth,refactor,backend" \
  --model claude-sonnet \
  --source cursor

# 2. 如果产出了具体文档，归档为 artifact
npm run ai-vault -- ingest artifact "JWT认证方案设计文档" \
  --tags "auth,jwt,design" \
  --source "session: 用AI重构用户认证模块"

# 3. 如果提炼出了可复用的知识
npm run ai-vault -- ingest knowledge "JWT vs Session 的选型结论" \
  --tags "auth,jwt,session,decision"

# 4. 更新索引
npm run index

# 5. 提交到 git
npm run ai-vault -- commit "session: 用AI重构用户认证模块"

# 6. 后续检索
npm run search "JWT认证方案"              # 混合检索
npm run search "认证选型" --mode vec      # 语义检索
npm run search "auth" --mode fts          # 精确标签检索
```

### 导入已有笔记到 vault

```bash
# 批量导入(用 find + xargs)
find /path/to/existing/notes -name "*.md" -print0 | \
  xargs -0 -I{} npm run ai-vault -- ingest knowledge "imported-$(basename {})" -f {}

# 导入后重建索引
npm run index --rebuild
```

---

## 10. 添加外部服务(docker-compose)

`services/docker-compose.yml` 是扩展点，默认为空。当需要外部数据库等服务时:

1. 在 `services/docker-compose.yml` 中添加服务定义
2. 在 `.env` 中配置连接参数
3. `bootstrap.sh` 检测到非空定义会自动 `docker compose up -d`

示例(添加 Postgres):
```yaml
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: aivault
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-dev}
    volumes:
      - ../data/postgres:/var/lib/postgresql/data
    ports:
      - "5432:5432"
```

---

## 11. 技术栈

- **运行时**: Node.js ≥ 20 (锁定 24, 见 `.nvmrc`)
- **语言**: TypeScript (ESM)
- **存储**: better-sqlite3 (FTS5 内置) + sqlite-vec (向量)
- **嵌入**: @xenova/transformers (默认, ONNX) / Ollama (可选)
- **Frontmatter**: gray-matter (YAML)
- **CLI**: commander.js
