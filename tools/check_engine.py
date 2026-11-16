"""引擎完整性与扩展兼容性检查；--relock 仅供用户批准后的维护者使用。"""
import argparse
import hashlib
import inspect
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

REPO_ROOT = Path(__file__).resolve().parent.parent
LOCK_PATH = REPO_ROOT / "engine.lock"
LOCK_VERSION = 1
CATEGORIES = (
    "condition", "effect", "pursuit_behavior", "hook", "value_source",
    "ai_context", "module_field",
)
PURSUIT_METHODS = ("on_activate", "advance", "on_player_move", "build_context")
CATALOG_PATH = "game_state/builtin/CATALOG.md"
FIXED_CORE = (
    CATALOG_PATH, "main.py", "webui/server.py", "tools/check_engine.py", "AGENTS.md",
    "tools/validate_modules.py",
)
# 校验子进程的入口和 harness 也需要校验，不能在哈希失败后绕道执行。
PYTHON_TREES = ("game_state", "ai_layers", "tools/smoke")
RECORD_FIELDS = {"category", "name", "signature", "schema", "doc"}
NS_PATTERN = re.compile(r"[a-z][a-z0-9_]*\Z")
HASH_PATTERN = re.compile(r"[0-9a-f]{64}\Z")


class CheckError(ValueError):
    pass


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise CheckError(f"JSON 重复键：{key!r}")
        result[key] = value
    return result


def read_json(path):
    if path.is_symlink() or not path.is_file():
        raise CheckError(f"缺少普通文件或文件为符号链接：{path}")
    return json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_object)


def walk_files(root, skip_cache_dirs=False):
    """忽略编译缓存，拒绝链接；内核目录中任何位置的 .py 均须纳入。"""
    if root.is_symlink() or not root.is_dir():
        raise CheckError(f"缺少普通目录或目录为符号链接：{root}")
    for current, dirs, files in os.walk(root, followlinks=False):
        for name in dirs + files:
            path = Path(current) / name
            if path.is_symlink():
                raise CheckError(f"保护范围内不允许符号链接：{path}")
        dirs[:] = sorted(name for name in dirs if not skip_cache_dirs or name != "__pycache__")
        for name in sorted(files):
            if name.endswith((".pyc", ".pyo")):
                continue
            path = Path(current) / name
            if not path.is_file():
                raise CheckError(f"保护范围内不允许非普通文件：{path}")
            yield path


def digest(path):
    if path.is_symlink() or not path.is_file():
        raise CheckError(f"缺少普通文件或文件为符号链接：{path}")
    return hashlib.sha256(path.read_bytes()).hexdigest()


def snapshot():
    core_paths = {REPO_ROOT / name for name in FIXED_CORE}
    for tree in PYTHON_TREES:
        core_paths.update(path for path in walk_files(REPO_ROOT / tree) if path.suffix == ".py")
    core = {
        path.relative_to(REPO_ROOT).as_posix(): digest(path)
        for path in sorted(core_paths)
    }
    root = REPO_ROOT / "extensions"
    extension_paths = list(walk_files(root, skip_cache_dirs=True))
    namespaces = []
    for path in sorted(root.iterdir()):
        if path.name == "__pycache__":
            continue
        if path.is_dir():
            if not NS_PATTERN.fullmatch(path.name):
                raise CheckError(f"扩展命名空间目录名无效：{path.name}")
            namespaces.append(path.name)
    extensions = {
        path.relative_to(REPO_ROOT).as_posix(): digest(path)
        for path in sorted(extension_paths)
    }
    return {"core": core, "extensions": extensions, "extension_namespaces": namespaces}


def catalog_index(records):
    if not isinstance(records, list) or not records:
        raise CheckError("catalog 必须是非空 JSON 列表")
    indexed = {}
    for record in records:
        if not isinstance(record, dict) or set(record) != RECORD_FIELDS:
            raise CheckError(f"catalog 条目必须且只能包含 {sorted(RECORD_FIELDS)}")
        category, name = record["category"], record["name"]
        if category not in CATEGORIES or not isinstance(name, str) or not NS_PATTERN.fullmatch(name):
            raise CheckError(f"catalog 内置类别或名称无效：{category!r}/{name!r}")
        signature = record["signature"]
        if category == "pursuit_behavior":
            if not isinstance(signature, dict) or set(signature) != set(PURSUIT_METHODS):
                raise CheckError(f"{name} 必须独立记录追猎行为四个方法的签名")
            signatures = signature.values()
        else:
            signatures = [signature]
        if any(not isinstance(s, str) or not s.startswith("(") for s in signatures):
            raise CheckError(f"{category}/{name} 的 signature 必须是 inspect.signature 字符串")
        if not isinstance(record["doc"], str):
            raise CheckError(f"{category}/{name} 的 doc 必须是字符串")
        schema = record["schema"]
        if schema is not None and not isinstance(schema, (str, dict)):
            raise CheckError(f"{category}/{name} 的 schema 必须是 null、字符串或对象")
        key = (category, name)
        if key in indexed:
            raise CheckError(f"catalog 重复条目：{category}/{name}")
        indexed[key] = record
    return indexed


def read_catalog():
    path = REPO_ROOT / CATALOG_PATH
    if path.is_symlink() or not path.is_file():
        raise CheckError(f"缺少普通 catalog 文件：{path}")
    blocks = re.findall(r"^```json[ \t]*\r?\n(.*?)^```[ \t]*$", path.read_text(encoding="utf-8"), re.M | re.S)
    if len(blocks) != 1:
        raise CheckError("CATALOG.md 必须包含且仅包含一个 json fenced code 列表")
    records = json.loads(blocks[0], object_pairs_hook=unique_object)
    catalog_index(records)
    return records


def same_contract(left, right):
    if left != right:
        return False
    # dict schema 的第一个键决定标量包装方式，键顺序也是约定的一部分。
    if isinstance(left["schema"], dict):
        return list(left["schema"]) == list(right["schema"])
    return True


def check_baseline(baseline, current):
    old, new = catalog_index(baseline), catalog_index(current)
    problems = []
    for key, record in old.items():
        label = "/".join(key)
        if key not in new:
            problems.append(f"删除了既有 catalog 名称：{label}")
        elif not same_contract(record, new[key]):
            problems.append(f"改变了既有 catalog 约定（signature/schema/doc）：{label}")
    if problems:
        raise CheckError("\n".join(problems))


def validate_hash_map(value, section):
    if not isinstance(value, dict):
        raise CheckError(f"锁的 {section} 必须是哈希对象")
    for name, value_hash in value.items():
        path = PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or path.as_posix() != name:
            raise CheckError(f"锁包含不合法的相对路径：{name!r}")
        if not isinstance(value_hash, str) or not HASH_PATTERN.fullmatch(value_hash):
            raise CheckError(f"锁包含不合法的 SHA-256：{name}")
        if section == "extensions" and (not path.parts or path.parts[0] != "extensions"):
            raise CheckError(f"锁的扩展路径不在 extensions 下：{name}")


def read_lock():
    lock = read_json(LOCK_PATH)
    fields = {"lock_version", "core", "extensions", "extension_namespaces", "catalog_baseline"}
    if not isinstance(lock, dict) or set(lock) != fields or lock["lock_version"] != LOCK_VERSION:
        raise CheckError("engine.lock 格式或版本不支持；不要自动重建锁")
    for section in ("core", "extensions"):
        validate_hash_map(lock[section], section)
    namespaces = lock["extension_namespaces"]
    if not isinstance(namespaces, list) or any(not isinstance(ns, str) or not NS_PATTERN.fullmatch(ns) for ns in namespaces):
        raise CheckError("锁的 extension_namespaces 必须是命名空间列表")
    if len(set(namespaces)) != len(namespaces):
        raise CheckError("锁的 extension_namespaces 有重复项")
    for name in lock["extensions"]:
        parts = PurePosixPath(name).parts
        if len(parts) > 2 and parts[1] not in namespaces:
            raise CheckError(f"扩展锁的命名空间记录不完整：{name}")
    catalog_index(lock["catalog_baseline"])
    return lock


def check_hashes(lock, current):
    problems = []
    for section in ("core", "extensions"):
        old, new = lock[section], current[section]
        for name in sorted(old):
            if name not in new:
                problems.append(f"缺失已锁文件：{name}")
            elif old[name] != new[name]:
                problems.append(f"已锁文件哈希改变：{name}")
        for name in sorted(set(new) - set(old)):
            if section == "core":
                problems.append(f"新增内核文件：{name}")
            else:
                parts = PurePosixPath(name).parts
                if len(parts) < 3 or parts[1] in lock["extension_namespaces"]:
                    problems.append(f"不能在扩展根目录或已有命名空间新增文件：{name}")
    missing_ns = set(lock["extension_namespaces"]) - set(current["extension_namespaces"])
    problems.extend(f"缺失已锁扩展命名空间：{ns}" for ns in sorted(missing_ns))
    if problems:
        raise CheckError("\n".join(problems))


def check_runtime_catalog(expected):
    # 普通模式只会在哈希和 baseline 检查通过后进入此处。
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(REPO_ROOT / "tools/smoke"))
    from harness import load_package

    load_package()
    from tcoai.game_state.registry import CATEGORIES as runtime_categories, build_engine

    if tuple(runtime_categories) != CATEGORIES:
        raise CheckError("注册器类别发生变化，需要用户确认")
    engine = build_engine(extensions_dir=None)
    actual = []
    for category in CATEGORIES:
        for entry in engine.registry(category).entries():
            if entry.owner is not None:
                raise CheckError(f"内置 catalog 引擎混入扩展条目：{entry.name}")
            if category == "pursuit_behavior":
                signature = {
                    method: str(inspect.signature(getattr(entry.impl, method)))
                    for method in PURSUIT_METHODS
                }
            else:
                signature = str(inspect.signature(entry.impl))
            actual.append({
                "category": category, "name": entry.name, "signature": signature,
                "schema": entry.schema, "doc": entry.doc,
            })
    declared, registered = catalog_index(expected), catalog_index(actual)
    problems = []
    for key in sorted(set(declared) | set(registered)):
        label = "/".join(key)
        if key not in declared:
            problems.append(f"内置能力未登记 catalog：{label}")
        elif key not in registered:
            problems.append(f"catalog 名称未注册：{label}")
        elif not same_contract(declared[key], registered[key]):
            problems.append(f"catalog 与 impl 签名/schema/doc 不一致：{label}")
    if problems:
        raise CheckError("\n".join(problems))
    print(f"CATALOG 通过：{len(actual)} 个内置能力", flush=True)


def run_subprocesses():
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    for script in ("tools/validate_modules.py", "tools/smoke/run_smoke.py"):
        print(f"运行 {script}", flush=True)
        completed = subprocess.run(
            [sys.executable, "-B", str(REPO_ROOT / script)], cwd=str(REPO_ROOT), env=env,
            check=False,
        )
        if completed.returncode:
            raise CheckError(f"{script} 失败，退出码 {completed.returncode}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--relock", action="store_true", help="仅维护者：确认旧 catalog 约定未改变、验证通过后显式刷新锁")
    args = parser.parse_args(argv)
    try:
        if not args.relock and not LOCK_PATH.exists():
            raise CheckError("engine.lock 尚未定版：停止检查，未加载内核；请维护者经用户确认后 --relock")
        old_lock = read_lock() if LOCK_PATH.exists() or LOCK_PATH.is_symlink() else None
        before = snapshot()
        if not args.relock:
            check_hashes(old_lock, before)
            print("文件清单与 SHA-256 检查通过", flush=True)
        else:
            print("维护者 --relock：将验证当前代码；此操作不代表旧哈希检查通过", flush=True)
        catalog = read_catalog()
        if old_lock is not None:
            check_baseline(old_lock["catalog_baseline"], catalog)
        check_runtime_catalog(catalog)
        run_subprocesses()
        # 避免把验证期间并发修改的代码锁定为“已验证”。这不是权限隔离或 TOCTOU 沙箱。
        if snapshot() != before:
            raise CheckError("验证期间受保护文件发生变化，未刷新锁，请在代码稳定后重新检查")
        if args.relock:
            lock = {"lock_version": LOCK_VERSION, **before, "catalog_baseline": catalog}
            temporary = LOCK_PATH.with_name("engine.lock.tmp")
            if temporary.exists() or temporary.is_symlink():
                raise CheckError(f"锁临时路径已存在，停止以免覆盖：{temporary}")
            try:
                with temporary.open("x", encoding="utf-8") as stream:
                    json.dump(lock, stream, ensure_ascii=False, indent=2)
                    stream.write("\n")
                temporary.replace(LOCK_PATH)
            finally:
                if temporary.exists():
                    temporary.unlink()
            print("engine.lock 已显式刷新", flush=True)
        print("引擎检查通过", flush=True)
        return 0
    except (CheckError, OSError, ValueError, TypeError, ImportError) as exc:
        print(f"引擎检查失败：{exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
