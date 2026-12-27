"""Prepare a GitHub comment from changed diagrams in committed LikeC4 projects."""

from __future__ import annotations

import argparse
from dataclasses import dataclass, replace
import inspect
import io
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / ".agents/skills/c4spec/scripts"))
sys.path.insert(0, str(ROOT / "prototype/native-diff-first"))
from diff import select_project
from inline_diff import (
    MAX_EDGES, OutlineStyle, Overlay, UnsupportedFixture, build_view_overlay, escape_heading, render_overlay,
)

# Keep the existing marker so the publisher replaces or clears old comments.
MARKER = "<!-- c4spec-native-likec4-diff-review -->"
MAX_COMMENT_BYTES = 60_000
HEX = r"#[0-9a-fA-F]{3,8}"
NODE_STYLE = re.compile(rf"(?m)^ +classDef (\w+) fill:({HEX}),stroke:({HEX}),color:({HEX})$")
EDGE_STYLE = re.compile(rf"(?m)^ +linkStyle (\d+(?:,\d+)*) (stroke:{HEX}(?:,stroke-dasharray:[\d ]+)?)$")
MERMAID_FENCE = re.compile(r"^(`{3,})mermaid\n(.*?)^\1\n", re.MULTILINE | re.DOTALL)


COLLAPSED_LABEL = "[...]"


class UnsupportedPythonError(RuntimeError):
    """Raised when the running Python lacks a feature required for safe extraction."""


REQUIRED_PYTHON_MESSAGE = (
    'This script requires Python 3.11.4 or later because it needs '
    'TarFile.extractall(..., filter="data")'
)


def require_filtered_extraction() -> None:
    try:
        parameters = inspect.signature(tarfile.TarFile.extractall).parameters
    except (TypeError, ValueError):
        parameters = {}
    if "filter" not in parameters:
        raise UnsupportedPythonError(REQUIRED_PYTHON_MESSAGE)


@dataclass(frozen=True)
class Diagram:
    mermaid: str
    view: dict
    relations: dict[str, dict] | None = None
    elements: dict[str, dict] | None = None


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", "--literal-pathspecs", *args])


def snapshot(revision: str, model_dir: str, destination: Path) -> Path | None:
    if not git("ls-tree", revision, "--", model_dir):
        return None
    require_filtered_extraction()
    with tarfile.open(fileobj=io.BytesIO(git("archive", revision, "--", model_dir))) as archive:
        if any(not (entry.isfile() or entry.isdir()) for entry in archive.getmembers()):
            raise ValueError(f"Only regular files may be rendered in {model_dir}")
        archive.extractall(destination, filter="data")
    model = destination / model_dir
    return model if any(
        file.is_file() and file.suffix.lower() in {".c4", ".likec4"}
        for file in model.rglob("*")
    ) else None


def compile_model(compiler: Path, model: Path, *args: str) -> str:
    return subprocess.check_output([str(compiler), *args], cwd=model, text=True)


def diagrams(compiler: Path, model: Path, output: Path) -> dict[str, Diagram]:
    output.mkdir(parents=True)
    compile_model(compiler, model, "gen", "mermaid", "-o", str(output), ".")
    export = output / "computed.json"
    compile_model(compiler, model, "export", "json", "--skip-layout", "-o", str(export), ".")
    project = select_project(json.loads(export.read_text(encoding="utf-8")))
    views = project["views"]
    deployments = project.get("deployments") or {}
    relations = {**project.get("relations", {}), **deployments.get("relations", {})}
    elements = {**project.get("elements", {}), **deployments.get("elements", {})}
    return {
        path.stem: Diagram(
            path.read_text(encoding="utf-8").strip(),
            views[path.stem],
            relations=relations,
            elements=elements,
        )
        for path in sorted(output.rglob("*.mmd"))
    }


def diagram_states(compiler: Path, model: Path | None, output: Path):
    if model is None:
        return {}, {}
    compile_model(compiler, model, "validate", "--json", "--no-layout", ".")
    current = diagrams(compiler, model, output / "current")
    proposals = {}
    for index, diff in enumerate(json.loads(compile_model(compiler, model, "diff", "list", "--json", "."))):
        name = diff["id"]
        if name.startswith("-") or name in proposals:
            raise ValueError(f"Invalid or duplicate native diff {name!r}")
        scratch = output / f"diff-{index}"
        applied = scratch / "model"
        shutil.copytree(model, applied)
        # Each proposal is applied independently to a scratch copy.
        compile_model(compiler, applied, "diff", "apply", name, ".")
        compile_model(compiler, applied, "validate", "--json", "--no-layout", ".")
        proposals[name] = diagrams(compiler, applied, scratch / "diagrams")
    return current, proposals


def mermaid_block(source: str) -> str:
    longest = max((len(match.group()) for match in re.finditer(r"`+", source)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{fence}mermaid\n{source}\n{fence}\n"


def node_colors(diagram: Diagram | None) -> dict[str, tuple[str, str, str]]:
    if diagram is None:
        return {}
    nodes = [node for node in diagram.view["nodes"] if not node["children"] and node.get("shape") != "person"]
    colors = list(dict.fromkeys(node["color"] for node in nodes))
    definitions = NODE_STYLE.findall(diagram.mermaid)
    if len(colors) != len(definitions):
        raise UnsupportedFixture("Mermaid color definitions do not match the computed view")
    palette = {}
    # LikeC4 emits classes in first occurrence order. Verify the class name
    # too, including the suffixes it uses for sanitized-name collisions.
    for token, (name, fill, stroke, text) in zip(colors, definitions):
        base = re.sub(r"\W", "_", token, flags=re.ASCII)
        if not re.fullmatch(rf"{re.escape(base)}(?:_\d+)?", name):
            raise UnsupportedFixture(f"Unexpected Mermaid color class {name!r}")
        palette[token] = fill, stroke, text
    return {node["id"]: palette[node["color"]] for node in nodes}


def outlined_diagram(overlay: Overlay, before: Diagram | None, after: Diagram | None) -> str:
    displayed = after or before
    edges = displayed.view["edges"]
    edge_styles = {
        edges[int(index)]["id"]: style
        for indexes, style in EDGE_STYLE.findall(displayed.mermaid)
        for index in indexes.split(",")
        if int(index) < len(edges)
    }
    direction = displayed.view.get("autoLayout", {}).get("direction")
    theme = OutlineStyle(
        node_colors={**node_colors(before), **node_colors(after)},
        edge_styles=edge_styles,
        direction=direction if direction in {"TB", "BT", "LR", "RL"} else "TB",
    )
    return mermaid_block(render_overlay(overlay, outline=theme))


def whole_view_change(diagram: Diagram, view_id: str, title: str, *, added: bool) -> str:
    label = "Added" if added else "Removed"
    if diagram.view.get("_type") == "element":
        empty = {"nodes": [], "edges": []}
        before, after = (empty, diagram.view) if added else (diagram.view, empty)
        try:
            overlay = build_view_overlay(before, after, view_id, title)
            rendered = outlined_diagram(overlay, None if added else diagram, diagram if added else None)
        except UnsupportedFixture:
            pass
        else:
            return f"**{label} · {title}**\n\n" + rendered
    indicator = "🟩" if added else "🟥"
    return f"{indicator} **{label} · {title}**\n\n" + mermaid_block(diagram.mermaid)


def _endpoint_ref(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        for key in ("model", "deployment", "id"):
            item = value.get(key)
            if isinstance(item, str):
                return item
    return ""


def _element_title(element_id: str, elements: dict[str, dict] | None) -> str:
    if elements and isinstance(elements.get(element_id), dict):
        title = elements[element_id].get("title")
        if isinstance(title, str) and title.strip():
            return title.strip()
    return element_id


def _resolve_edge_relations(edge: dict, diagram: Diagram | None) -> list[dict] | None:
    raw_ids = edge.get("relations")
    if not isinstance(raw_ids, list) or not raw_ids or diagram is None or diagram.relations is None:
        return None
    resolved = []
    for raw_id in raw_ids:
        rel = diagram.relations.get(str(raw_id))
        if not isinstance(rel, dict):
            return None
        source = _endpoint_ref(rel.get("source"))
        target = _endpoint_ref(rel.get("target"))
        title = rel.get("title").strip() if isinstance(rel.get("title"), str) else ""
        resolved.append({
            "key": (source, target, title),
            "source": source,
            "target": target,
            "title": title,
            "source_title": _element_title(source, diagram.elements),
            "target_title": _element_title(target, diagram.elements),
        })
    return resolved


def _diff_underlying_relations(before_rels: list[dict], after_rels: list[dict]):
    remaining = list(after_rels)
    unchanged: list[dict] = []
    removed: list[dict] = []
    for rel in before_rels:
        match = next((idx for idx, candidate in enumerate(remaining) if candidate["key"] == rel["key"]), None)
        if match is not None:
            unchanged.append(remaining.pop(match))
        else:
            removed.append(rel)
    return unchanged, removed, remaining


def _duplicate_relation_titles(rels: list[dict]) -> set[str]:
    counts: dict[str, int] = {}
    for rel in rels:
        title = rel["title"]
        if title:
            counts[title] = counts.get(title, 0) + 1
    return {title for title, count in counts.items() if count > 1}


def _format_underlying_label(rel: dict, edge_source: str, edge_target: str, duplicates: set[str]) -> str:
    title = rel["title"]
    if not title:
        return f"{rel['source_title']} → {rel['target_title']}"
    if title not in duplicates:
        return title
    if rel["source"] != edge_source and rel["target"] == edge_target:
        return f"{rel['source_title']}: {title}"
    if rel["target"] != edge_target and rel["source"] == edge_source:
        return f"{rel['target_title']}: {title}"
    return f"{rel['source_title']} → {rel['target_title']}: {title}"


def _expand_collapsed_pair(old_edge: dict, new_edge: dict, before: Diagram, after: Diagram) -> list[dict] | None:
    before_rels = _resolve_edge_relations(old_edge, before)
    after_rels = _resolve_edge_relations(new_edge, after)
    if before_rels is None or after_rels is None:
        return None
    unchanged, removed, added = _diff_underlying_relations(before_rels, after_rels)
    if not removed and not added:
        return [{**new_edge, "state": "unchanged"}]
    duplicates = _duplicate_relation_titles([*unchanged, *removed, *added])
    expanded: list[dict] = []
    if len(unchanged) == 1:
        expanded.append({
            **new_edge,
            "state": "unchanged",
            "label": _format_underlying_label(unchanged[0], new_edge["source"], new_edge["target"], duplicates),
        })
    elif len(unchanged) > 1:
        expanded.append({**new_edge, "state": "unchanged", "label": COLLAPSED_LABEL})
    for rel in removed:
        expanded.append({
            **old_edge,
            "state": "removed",
            "label": _format_underlying_label(rel, old_edge["source"], old_edge["target"], duplicates),
        })
    for rel in added:
        expanded.append({
            **new_edge,
            "state": "added",
            "label": _format_underlying_label(rel, new_edge["source"], new_edge["target"], duplicates),
        })
    return expanded


def _has_collapsed_edge_change(before: Diagram, after: Diagram) -> bool:
    if before.view.get("_type") != "element" or after.view.get("_type") != "element":
        return False

    def collapsed_keys(diagram: Diagram) -> dict[tuple[str, str], list[tuple[str, str, str]]]:
        grouped: dict[tuple[str, str], list[tuple[str, str, str]]] = {}
        for edge in diagram.view.get("edges", []):
            if edge.get("label") != COLLAPSED_LABEL:
                continue
            rels = _resolve_edge_relations(edge, diagram)
            if rels is None:
                continue
            grouped.setdefault((edge["source"], edge["target"]), []).extend(r["key"] for r in rels)
        for keys in grouped.values():
            keys.sort()
        return grouped

    return collapsed_keys(before) != collapsed_keys(after)


def diagram_overlay(before: Diagram, after: Diagram, view_id: str, title: str) -> Overlay:
    def visible_graph(diagram: Diagram) -> dict[str, list[dict]]:
        # LikeC4's Mermaid export omits descriptions from nodes and edges.
        return {key: [{k: v for k, v in item.items() if k != "description"}
                      for item in diagram.view[key]] for key in ("nodes", "edges")}

    old_view = visible_graph(before)
    overlay = build_view_overlay(old_view, visible_graph(after), view_id, title, allow_unchanged=True)
    if overlay.counts["nodes"]["modified"]:
        raise UnsupportedFixture("The overlay cannot show both versions of a modified node")

    old_edges = {edge["id"]: edge for edge in old_view["edges"]}
    edges = []
    for edge in overlay.edges:
        if edge["state"] == "unchanged":
            old = old_edges.get(edge.get("asis_id"))
            if old is not None and edge.get("label") == COLLAPSED_LABEL:
                expanded = _expand_collapsed_pair(old, edge, before, after)
                if expanded is not None:
                    edges.extend(expanded)
                    continue
            edges.append(edge)
            continue
        if edge["state"] == "added" and edge.get("label") == COLLAPSED_LABEL:
            rels = _resolve_edge_relations(edge, after)
            if rels is not None:
                duplicates = _duplicate_relation_titles(rels)
                edges.extend(
                    {**edge, "label": _format_underlying_label(rel, edge["source"], edge["target"], duplicates)}
                    for rel in rels
                )
                continue
        if edge["state"] == "removed" and edge.get("label") == COLLAPSED_LABEL:
            rels = _resolve_edge_relations(edge, before)
            if rels is not None:
                duplicates = _duplicate_relation_titles(rels)
                edges.extend(
                    {**edge, "label": _format_underlying_label(rel, edge["source"], edge["target"], duplicates)}
                    for rel in rels
                )
                continue
        if edge["state"] != "modified":
            edges.append(edge)
            continue
        old = old_edges[edge["asis_id"]]
        if any(old.get(key) != edge.get(key) for key in ("parent", "line", "head", "tail", "color")):
            raise UnsupportedFixture("The overlay cannot show both styles of a modified relationship")
        if old.get("label") == COLLAPSED_LABEL or edge.get("label") == COLLAPSED_LABEL:
            expanded = _expand_collapsed_pair(old, edge, before, after)
            if expanded is not None:
                edges.extend(expanded)
                continue
        if old.get("label") == edge.get("label"):
            raise UnsupportedFixture("The overlay cannot show both styles of a modified relationship")
        edges.extend(({**old, "state": "removed"}, {**edge, "state": "added"}))
    if not any(item["state"] != "unchanged" for item in (*overlay.nodes, *edges)):
        raise UnsupportedFixture(f"{view_id}: no visible change to overlay")
    if len(edges) > MAX_EDGES:
        raise UnsupportedFixture("The relationship labels exceed the inline edge bound")
    # Keep the semantic counts from the match. The red/green pair is a display
    # of the edit to one relationship.
    return replace(overlay, edges=edges)


def diagram_change(before: Diagram | None, after: Diagram | None, view_id: str, title: str) -> str:
    if before is None:
        return whole_view_change(after, view_id, title, added=True)
    if after is None:
        return whole_view_change(before, view_id, title, added=False)
    if before.mermaid == after.mermaid and not _has_collapsed_edge_change(before, after):
        return ""
    if (before.view.get("_type") == after.view.get("_type") == "element" and
            before.view.get("title") == after.view.get("title") and
            before.view.get("autoLayout") == after.view.get("autoLayout")):
        try:
            overlay = diagram_overlay(before, after, view_id, title)
            states = {item["state"] for item in (*overlay.nodes, *overlay.edges)}
            legend = " · ".join(
                label for state, label in (
                    ("added", "+ Green outlines show additions"), ("removed", "− Red dashed outlines show removals"),
                )
                if state in states
            )
            return f"**{title}** · {legend}\n\n" + outlined_diagram(overlay, before, after)
        except UnsupportedFixture:
            pass
    return (f"**{title} · Before**\n\n" + mermaid_block(before.mermaid) +
            f"\n**{title} · After**\n\n" + mermaid_block(after.mermaid))


def changes(before: dict[str, Diagram], after: dict[str, Diagram], *, label: str = "") -> list[str]:
    blocks = []
    for view_id in sorted(before.keys() | after.keys()):
        left, right = before.get(view_id), after.get(view_id)
        title = escape_heading((right or left).view.get("title") or view_id)
        if label:
            title = f"{title} · {escape_heading(label)}"
        block = diagram_change(left, right, view_id, title)
        if block:
            blocks.append(block)
    return blocks


def compare(compiler: Path, base: str, head: str, model_dirs: list[str], scratch: Path) -> list[str]:
    blocks = []
    for index, model_dir in enumerate(model_dirs):
        if not git("diff", "--name-only", "-z", base, head, "--", model_dir):
            continue
        work = scratch / str(index)
        before, before_diffs = diagram_states(
            compiler, snapshot(base, model_dir, work / "base"), work / "base-views",
        )
        after, after_diffs = diagram_states(
            compiler, snapshot(head, model_dir, work / "head"), work / "head-views",
        )
        blocks.extend(changes(before, after))
        for name in sorted(before_diffs.keys() | after_diffs.keys()):
            blocks.extend(changes(before_diffs.get(name, after), after_diffs.get(name, after),
                                  label=f"Proposal {name}"))
    return blocks


def render_comment(blocks: list[str], *, repo: str, run_id: int, merge_base: str, head: str) -> tuple[str, str]:
    if not blocks:
        return "", ""
    header = f"{MARKER}\n### LikeC4 diagram changes\n\nMerge base: `{merge_base}` · PR head: `{head}`\n\n"
    full = header + "\n".join(blocks)
    link = f"[Download rendered diagrams](https://github.com/{repo}/actions/runs/{run_id}#artifacts)\n\n"
    comment = header + link
    for block in blocks:
        candidate = comment + block + "\n"
        if len(candidate.encode("utf-8")) <= MAX_COMMENT_BYTES:
            comment = candidate
    return comment, full


def write_png_inputs(document: str, output: Path) -> None:
    # Mermaid CLI's Markdown reader skips fences longer than three backticks.
    # Render each exact source as Mermaid and generate an index of static images.
    names = []

    def write_diagram(match: re.Match[str]) -> str:
        name = f"diagram-{len(names) + 1}"
        names.append(name)
        (output / f"{name}.mmd").write_text(match[2], encoding="utf-8")
        return f"![Diagram {len(names)}](./{name}.png)\n"

    index = MERMAID_FENCE.sub(write_diagram, document)
    (output / "diagrams.md").write_text(index, encoding="utf-8")
    (output / "diagram-names.txt").write_text("\n".join(names) + "\n", encoding="utf-8")


def project_path(value: str) -> str:
    path = PurePosixPath(value)
    if path.is_absolute() or str(path) == "." or ".." in path.parts:
        raise argparse.ArgumentTypeError("Expected a repository-relative project directory")
    return str(path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--pr", required=True, type=int)
    parser.add_argument("--run-id", required=True, type=int)
    parser.add_argument("--compiler", required=True, type=Path)
    parser.add_argument("--model-dir", action="append", type=project_path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        require_filtered_extraction()
        if not all(re.fullmatch(r"[0-9a-f]{40}", ref) for ref in (args.base, args.head)):
            raise ValueError("Expected full Git commit SHAs")
        merge_base = git("merge-base", args.base, args.head).decode().strip()
        compiler = args.compiler.resolve(strict=True)
        version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["dependencies"]["likec4"]
        if compile_model(compiler, Path.cwd(), "--version").strip() != version:
            raise ValueError(f"Expected LikeC4 {version}")
        with TemporaryDirectory(prefix="c4spec-pr-views-") as directory:
            blocks = compare(compiler, merge_base, args.head, args.model_dir or ["architecture"], Path(directory))
        comment, full = render_comment(
            blocks, repo=args.repo, run_id=args.run_id, merge_base=merge_base, head=args.head,
        )
        args.out.mkdir(parents=True, exist_ok=True)
        note = comment.encode("utf-8")
        (args.out / "comment.md").write_bytes(note)
        diagrams_path = args.out / "diagrams.md"
        if full:
            write_png_inputs(full, args.out)
        else:
            diagrams_path.unlink(missing_ok=True)
        (args.out / "metadata.json").write_text(json.dumps({
            "repo": args.repo,
            "pr": args.pr,
            "runId": args.run_id,
            "base": args.base,
            "head": args.head,
            "commentBytes": len(note),
        }), encoding="utf-8")
    except UnsupportedPythonError as error:
        print(error, file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
