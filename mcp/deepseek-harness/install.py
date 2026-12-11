#!/usr/bin/env python3
"""Attach the desktop planner to installed DeepSeek Harness profiles on this Mac."""
import argparse
import datetime
import json
import os
import re
import shutil
import tempfile
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--app", type=Path, default=Path.home()/"Applications/个人日程助手.app")
parser.add_argument("--profile-dir", type=Path, default=Path.home()/".dsh/profiles")
parser.add_argument("--profiles", nargs="+", choices=("desktop","headless"), default=("desktop","headless"))
args = parser.parse_args()
exe = args.app.resolve()/"Contents/Resources/runtime/desktop-mcp"
if not os.access(exe, os.X_OK):
    parser.error("请先安装 Mac 应用或通过 --app 指定它的位置")
quote = lambda text: json.dumps(str(text),ensure_ascii=False)
start, end = "# BEGIN Dayfold Planner MCP", "# END Dayfold Planner MCP"
patch = f"""{start}
- insert:
    - id: dayfold-planner-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: planner
        transport: stdio
        command: {quote(exe)}
        env:
          PLANNER_DATA_DIR: {quote(Path.home()/"Library/Application Support/DayfoldPlanner")}
          PLANNER_CLIENT_NAME: DeepSeek-Harness
        failOnStartupError: false
{end}
"""
# The official Harness file-system skill provider scans $DSH_HOME/skills for every workspace.
skill_source = Path(__file__).parent / "skills" / "dayfold" / "SKILL.md"
skill_target = args.profile_dir.parent / "skills" / "dayfold" / "SKILL.md"
skill_bytes = skill_source.read_bytes()
prior_skill = skill_target.read_bytes() if skill_target.exists() else None
if prior_skill is not None and prior_skill != skill_bytes and b"<!-- Dayfold Planner" not in prior_skill:
    parser.error(f"已存在其他 /dayfold 技能，原文件保留：{skill_target}")

for profile in args.profiles:
    path = args.profile_dir/profile/"cordis.patch.yml"
    if not path.is_file():
        parser.error(f"未找到已安装的 profile: {path}")
    original = path.read_bytes()
    text = original.decode()
    if start in text:
        if text.count(start)!=1 or text.count(end)!=1: parser.error(f"标记不完整，请检查 {path}")
        new = re.sub(r"(?ms)^"+re.escape(start)+".*?^"+re.escape(end)+r"\n?",lambda _:patch,text,count=1)
    else:
        if "dayfold-planner-mcp" in text: parser.error(f"存在同名记录，请检查 {path}")
        content = [line.strip() for line in text.splitlines() if line.strip() and not line.strip().startswith("#")]
        if content==["[]"]:
            text=re.sub(r"(?m)^\s*\[\]\s*$","",text)
        elif content and not content[0].startswith("-"):
            parser.error(f"此脚本仅支持顶层 YAML 数组，请手动添加模板: {path}")
        new=text.rstrip("\n")+"\n"+patch
    if new==original.decode():
        print(f"{profile} 已配置")
        continue
    stamp=datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    backup=path.with_name("cordis.patch.yml.dayfold-backup-"+stamp)
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        temp=Path(f.name)
        f.write(new.encode())
    try:
        shutil.copymode(path,temp)
        if path.read_bytes()!=original: raise SystemExit("配置发生变化，请重试")
        shutil.copy2(path,backup)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
    print(f"{profile} 已接入。原配置备份 {backup}")


if prior_skill != skill_bytes:
    skill_target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=skill_target.parent, delete=False) as out:
        staged = Path(out.name)
        out.write(skill_bytes)
    try:
        if skill_target.is_symlink() or (skill_target.read_bytes() if skill_target.exists() else None) != prior_skill:
            raise SystemExit(f"技能目录在安装时发生变化，请重试：{skill_target}")
        if prior_skill is not None:
            stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
            shutil.copy2(skill_target, skill_target.with_name("SKILL.md.dayfold-backup-" + stamp))
        staged.replace(skill_target)
    finally:
        staged.unlink(missing_ok=True)
print(f"DeepSeek 聊天技能 /dayfold 已安装：{skill_target}")
