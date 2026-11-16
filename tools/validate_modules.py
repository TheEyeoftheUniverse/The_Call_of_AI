"""模组校验：python tools/validate_modules.py [模组 JSON 路径...]（默认校验 modules/ 下全部模组）"""
import glob
import os
import sys

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(TOOLS_DIR)
sys.path.insert(0, os.path.join(TOOLS_DIR, "smoke"))

from harness import load_package  # noqa: E402


def main(argv):
    load_package()
    from tcoai.game_state.module_loader import read_module_file, validate_module
    from tcoai.game_state.registry import get_default_engine

    engine = get_default_engine()
    for err in engine.extension_errors:
        print(f"✗ 扩展 {err['extension']} 加载失败：{err['error']}")

    paths = argv[1:] or sorted(glob.glob(os.path.join(REPO_ROOT, "modules", "*.json")))
    failed = False
    for path in paths:
        name = os.path.relpath(path, REPO_ROOT)
        try:
            data = read_module_file(path)
        except Exception as exc:  # noqa: BLE001
            print(f"✗ {name}: 无法读取（{exc}）")
            failed = True
            continue
        issues = validate_module(data, engine)
        errors = [i for i in issues if i.level == "error"]
        warnings = [i for i in issues if i.level != "error"]
        mark = "✗" if errors else "✓"
        print(f"{mark} {name}: {len(errors)} 个错误，{len(warnings)} 个警告")
        for issue in errors + warnings:
            print(f"    {issue}")
        failed = failed or bool(errors)
    return 1 if failed or engine.extension_errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
