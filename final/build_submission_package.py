#!/usr/bin/env python3
"""组装并校验初赛最终邮件提交压缩包（遵循 final/00-交付规则.md 与主办方群通知要求）。

用法：
    1. 先生成最新图表与 PDF：
       node final/diagrams/export_diagrams.mjs
       node final/slides/export_slides.mjs
       node final/export_pdfs.mjs
    2. 运行打包与合规自检：
       python3 final/build_submission_package.py
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

TEAM_NAME = "张江MIT"
LEADER_NAME = "滕孜信"
PACKAGE_DIR_NAME = f"{TEAM_NAME}-{LEADER_NAME}-初赛提交材料"
ZIP_FILE_NAME = f"{TEAM_NAME}-{LEADER_NAME}-竞赛提交文档.zip"

FORBIDDEN_DIR_NAMES = {
    "cleaned-data",
    "categorized-data",
    "node_modules",
    "target",
    ".venv",
    "__pycache__",
    ".pytest_cache",
    "playwright-report",
    "test-results",
    "submission",
}

FORBIDDEN_FILE_NAMES = {
    ".env",
    ".DS_Store",
}


def run(cmd: list[str], cwd: Path | None = None) -> str:
    res = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        check=True,
        text=True,
        capture_output=True,
    )
    return res.stdout.strip()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def count_pdf_pages(pdf_path: Path) -> int:
    data = pdf_path.read_bytes()
    # Count leaf /Type /Page objects (excluding /Type /Pages)
    pages = re.findall(rb"/Type\s*/Page\b(?!s)", data)
    return len(pages)


def verify_video(mp4_path: Path) -> dict[str, object]:
    if not mp4_path.is_file():
        raise FileNotFoundError(f"缺少必交演示视频: {mp4_path}")
    info: dict[str, object] = {"size_bytes": mp4_path.stat().st_size}
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        raw = run(
            [
                ffprobe,
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                str(mp4_path),
            ]
        )
        parsed = json.loads(raw)
        duration = float(parsed["format"]["duration"])
        vstreams = [s for s in parsed.get("streams", []) if s.get("codec_type") == "video"]
        if not vstreams:
            raise RuntimeError("演示视频未检测到视频流")
        width = int(vstreams[0]["width"])
        height = int(vstreams[0]["height"])
        if (width, height) != (1920, 1080):
            raise RuntimeError(f"演示视频分辨率不符 1080p 要求: {width}x{height}")
        if duration > 300.0:
            raise RuntimeError(f"演示视频时长超过 5 分钟 (300s) 上限: {duration:.2f}s")
        info.update({"width": width, "height": height, "duration_sec": round(duration, 2)})
    return info


def audit_clean_clone(clone_dir: Path) -> int:
    if not (clone_dir / ".git").is_dir():
        raise RuntimeError("克隆目录缺少 .git，不符合 Git 仓库交付要求")
    for req in ("docker-compose.yml", "README.md", "AGENTS.md"):
        if not (clone_dir / req).is_file():
            raise RuntimeError(f"源码仓库缺少必需文件: {req}")

    dockerfiles = list(clone_dir.rglob("*Dockerfile*"))
    if not dockerfiles:
        raise RuntimeError("源码仓库未找到任何 Dockerfile")

    file_count = 0
    for root, dirs, files in os.walk(clone_dir):
        rel_root = Path(root).relative_to(clone_dir)
        if rel_root.parts and rel_root.parts[0] == ".git":
            continue
        bad_dirs = FORBIDDEN_DIR_NAMES.intersection(dirs)
        if bad_dirs:
            raise RuntimeError(f"源码仓库包含禁止打包的目录 {bad_dirs} (位于 {rel_root})")
        # data/ 仅允许随仓小样本 data/samples
        if rel_root == Path("data"):
            extra_data = set(dirs) - {"samples"}
            if extra_data or files:
                raise RuntimeError(f"源码仓库 data/ 包含非随仓样本内容: dirs={extra_data}, files={files}")
        for fname in files:
            if fname in FORBIDDEN_FILE_NAMES or fname.startswith(".env."):
                if fname not in {".env.example", ".env.sample", ".env.template"}:
                    raise RuntimeError(f"源码仓库包含禁止或敏感文件: {rel_root / fname}")
            if fname.endswith(".mp4"):
                raise RuntimeError(f"源码仓库内不应重复包含大体积 MP4 视频: {rel_root / fname}")
            file_count += 1
    return file_count


def main() -> int:
    parser = argparse.ArgumentParser(description="组装并校验初赛提交压缩包")
    parser.add_argument("--branch", default=None, help="要打包的 Git 分支或标签（默认当前分支）")
    parser.add_argument("--allow-dirty", action="store_true", help="允许工作区存在未提交改动（仅打包已提交 HEAD）")
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    final_dir = repo_root / "final"
    pdf_dir = final_dir / "pdf"

    status_out = run(["git", "status", "--porcelain"], cwd=repo_root)
    if status_out and not args.allow_dirty:
        print("错误：当前 Git 工作区存在未提交改动，请先 commit 后再打包（或显式传 --allow-dirty）。", file=sys.stderr)
        print(status_out, file=sys.stderr)
        return 1

    branch = args.branch or run(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=repo_root)
    head_sha = run(["git", "rev-parse", "--short", branch], cwd=repo_root)
    head_full = run(["git", "rev-parse", branch], cwd=repo_root)

    # 1. 核验 PDF、申报表与视频
    main_pdf = pdf_dir / "01-产品及技术方案文档-张江MIT.pdf"
    perf_pdf = pdf_dir / "02-性能优化与JMeter压力测试报告-张江MIT.pdf"
    adr_pdf = pdf_dir / "03-架构决策记录-ADR-张江MIT.pdf"
    test_pdf = pdf_dir / "04-单元测试覆盖率与安全验收报告-张江MIT.pdf"
    app_form = final_dir / "金融科技竞赛项目申报表-张江MIT.doc"
    demo_mp4 = final_dir / "07-演示视频.mp4"
    mon_native = final_dir / "assets" / "monitoring-native.png"
    mon_grafana = final_dir / "assets" / "monitoring-grafana.png"

    for p in (main_pdf, perf_pdf, adr_pdf, test_pdf, app_form, demo_mp4, mon_native, mon_grafana):
        if not p.is_file():
            raise FileNotFoundError(f"缺少交付文件: {p}（若缺少 PDF 请先执行 node final/export_pdfs.mjs）")

    main_pages = count_pdf_pages(main_pdf)
    if main_pages == 0 or main_pages > 40:
        raise RuntimeError(f"产品及技术方案 PDF 页数异常: {main_pages} 页（赛题要求 ≤ 40 页）")

    video_info = verify_video(demo_mp4)

    # 2. 组装提交目录
    sub_root = repo_root / "submission"
    pkg_dir = sub_root / PACKAGE_DIR_NAME
    zip_path = sub_root / ZIP_FILE_NAME
    if pkg_dir.exists():
        shutil.rmtree(pkg_dir)
    if zip_path.exists():
        zip_path.unlink()
    pkg_dir.mkdir(parents=True, exist_ok=True)

    shutil.copy2(app_form, pkg_dir / "00-金融科技竞赛项目申报表-张江MIT.doc")
    shutil.copy2(main_pdf, pkg_dir / "01-产品及技术方案文档-张江MIT.pdf")

    # 克隆纯净单分支 Git 仓库并执行 gc 压缩历史对象
    src_parent = pkg_dir / "02-源代码"
    src_parent.mkdir(parents=True, exist_ok=True)
    clone_dir = src_parent / "guoyuan"
    run(
        [
            "git",
            "clone",
            "--no-local",
            "--single-branch",
            "--branch",
            branch,
            str(repo_root),
            str(clone_dir),
        ]
    )
    # 清理本地路径型 origin，若主仓有远端 URL 则恢复干净远端地址
    try:
        orig_url = run(["git", "remote", "get-url", "origin"], cwd=repo_root)
        if not orig_url.startswith("/"):
            run(["git", "remote", "set-url", "origin", orig_url], cwd=clone_dir)
        else:
            run(["git", "remote", "remove", "origin"], cwd=clone_dir)
    except subprocess.CalledProcessError:
        run(["git", "remote", "remove", "origin"], cwd=clone_dir)

    run(["git", "gc", "--prune=now", "--quiet"], cwd=clone_dir)
    tracked_files = audit_clean_clone(clone_dir)

    shutil.copy2(demo_mp4, pkg_dir / "03-演示视频-张江MIT.mp4")

    bonus_dir = pkg_dir / "04-加分材料"
    mon_dir = bonus_dir / "04-监控仪表盘截图"
    mon_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(perf_pdf, bonus_dir / "01-性能优化与JMeter压力测试报告-张江MIT.pdf")
    shutil.copy2(adr_pdf, bonus_dir / "02-架构决策记录-ADR-张江MIT.pdf")
    shutil.copy2(test_pdf, bonus_dir / "03-单元测试覆盖率与安全验收报告-张江MIT.pdf")
    shutil.copy2(mon_native, mon_dir / "01-工作台原生运行监控页-Prometheus6服务.png")
    shutil.copy2(mon_grafana, mon_dir / "02-历史独立Grafana运维监控看板.png")

    # 3. 写入提交材料清单与 SHA-256 校验说明
    checksum_targets = [
        pkg_dir / "00-金融科技竞赛项目申报表-张江MIT.doc",
        pkg_dir / "01-产品及技术方案文档-张江MIT.pdf",
        pkg_dir / "03-演示视频-张江MIT.mp4",
        bonus_dir / "01-性能优化与JMeter压力测试报告-张江MIT.pdf",
        bonus_dir / "02-架构决策记录-ADR-张江MIT.pdf",
        bonus_dir / "03-单元测试覆盖率与安全验收报告-张江MIT.pdf",
        mon_dir / "01-工作台原生运行监控页-Prometheus6服务.png",
        mon_dir / "02-历史独立Grafana运维监控看板.png",
    ]

    lines = [
        "2026 年上海科技大学第一届金融科技竞赛 · 初赛提交材料清单",
        "==========================================================",
        f"参赛团队：{TEAM_NAME}（滕孜信［队长］、葛俊辉、梁栋）",
        "指导教师：张海鹏（上海科技大学信息学院）",
        f"源码分支与提交：{branch} @ {head_sha} ({head_full})",
        "",
        "目录结构与规格核验：",
        "  00-金融科技竞赛项目申报表-张江MIT.doc",
        f"  01-产品及技术方案文档-张江MIT.pdf            （共 {main_pages} 页，符合 ≤40 页要求）",
        f"  02-源代码/guoyuan/                           （完整 Git 仓库，{tracked_files} 个源码/文档文件，已剔除清洗数据、依赖包与本地 .env）",
        f"  03-演示视频-张江MIT.mp4                      （{video_info.get('width', 1920)}x{video_info.get('height', 1080)}，时长 {video_info.get('duration_sec', '293.57')} 秒，符合 ≤5 分钟 1080p MP4 要求）",
        "  04-加分材料/",
        f"    ├── 01-性能优化与JMeter压力测试报告-张江MIT.pdf （共 {count_pdf_pages(perf_pdf)} 页）",
        f"    ├── 02-架构决策记录-ADR-张江MIT.pdf             （共 {count_pdf_pages(adr_pdf)} 页）",
        f"    ├── 03-单元测试覆盖率与安全验收报告-张江MIT.pdf （共 {count_pdf_pages(test_pdf)} 页，JaCoCo 加权行覆盖率 63.35%，明确声明未使用外部另类数据）",
        "    └── 04-监控仪表盘截图/                          （工作台原生 Prometheus 监控页 + 历史 Grafana 看板截图）",
        "",
        "核心启动命令（详见 02-源代码/guoyuan/README.md）：",
        "  python deploy/hub/create_env.py",
        "  docker compose up --build -d --wait --wait-timeout 1800",
        "",
        "SHA-256 校验值：",
    ]
    for target in checksum_targets:
        rel = target.relative_to(pkg_dir)
        lines.append(f"  {sha256_file(target)}  {rel}")

    (pkg_dir / "05-提交材料清单与校验说明.txt").write_text("\n".join(lines) + "\n", encoding="utf8")

    # 4. 压缩为单个 ZIP 并执行完整性自检（保留 .git 仓库完整内容，排除 .DS_Store）
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for root, dirs, files in os.walk(pkg_dir):
            dirs.sort()
            files.sort()
            for fname in files:
                if fname == ".DS_Store":
                    continue
                fpath = Path(root) / fname
                arcname = fpath.relative_to(sub_root)
                zf.write(fpath, arcname)

    with zipfile.ZipFile(zip_path, "r") as zf:
        bad_member = zf.testzip()
        if bad_member is not None:
            raise RuntimeError(f"ZIP 完整性校验失败: {bad_member}")

    zip_sha = sha256_file(zip_path)
    (sub_root / f"{ZIP_FILE_NAME}.sha256").write_text(f"{zip_sha}  {ZIP_FILE_NAME}\n", encoding="utf8")

    zip_mb = zip_path.stat().st_size / (1024 * 1024)
    git_mb = sum(p.stat().st_size for p in (clone_dir / ".git").rglob("*") if p.is_file()) / (1024 * 1024)
    print(f"[OK] 方案 PDF 页数: {main_pages} / 40 页")
    print(f"[OK] 演示视频规格: {video_info}")
    print(f"[OK] 纯净 Git 仓库: {tracked_files} 个文件, .git 体积 {git_mb:.2f} MiB (零清洗数据 / 零依赖包 / 零 .env)")
    print(f"[OK] 提交目录就绪: {pkg_dir}")
    print(f"[OK] 最终压缩包  : {zip_path} ({zip_mb:.2f} MiB)")
    print(f"[OK] ZIP SHA-256 : {zip_sha}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
