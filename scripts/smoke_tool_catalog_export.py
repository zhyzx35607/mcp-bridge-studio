#!/usr/bin/env python3

import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

from playwright.sync_api import sync_playwright


PROJECT_ROOT = Path(__file__).resolve().parents[1]
EXAMPLE_SERVER = PROJECT_ROOT / "examples" / "connection-playground-server.mjs"
NODE_LOADER = PROJECT_ROOT / "node_modules" / "tsx" / "dist" / "loader.mjs"
DOWNLOAD_NAME = "MCP工具目录.md"


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def available_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def start_server(work_directory, port):
    node = shutil.which("node")
    check(node is not None, "node must be available to start the local app and MCP fixture")
    check(NODE_LOADER.is_file(), f"tsx loader was not found: {NODE_LOADER}")
    environment = os.environ.copy()
    environment.update({"HOST": "127.0.0.1", "PORT": str(port)})
    process = subprocess.Popen(
        [node, "--import", str(NODE_LOADER), str(PROJECT_ROOT / "src" / "server.ts")],
        cwd=work_directory,
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
        start_new_session=(os.name != "nt"),
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
    )
    output = []

    def read_output():
        if process.stdout is not None:
            for line in process.stdout:
                output.append(line.rstrip())

    threading.Thread(target=read_output, daemon=True).start()
    return process, output


def wait_for_server(process, output, base_url):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("local app exited before becoming ready:\n" + "\n".join(output))
        try:
            with urlopen(f"{base_url}/api/playground/state", timeout=1) as response:
                if response.status == 200:
                    return
        except (OSError, URLError):
            pass
        time.sleep(0.2)
    raise RuntimeError("local app did not become ready:\n" + "\n".join(output))


def stop_server(process):
    if process.poll() is not None:
        return
    try:
        if os.name == "nt":
            process.terminate()
        else:
            os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=3)
    except (OSError, subprocess.TimeoutExpired):
        try:
            if os.name == "nt":
                process.kill()
            else:
                os.killpg(process.pid, signal.SIGKILL)
        except OSError:
            pass
        process.wait(timeout=3)


def get_json(base_url, path):
    with urlopen(f"{base_url}{path}", timeout=10) as response:
        check(response.status == 200, f"GET {path} returned HTTP {response.status}")
        return json.loads(response.read().decode("utf-8"))


def markdown_inline(value):
    text = "" if value is None else str(value)
    return " ".join(text.replace("`", r"\`").split())


def field_type(field):
    schema = field.get("schema") or {"type": field.get("type")}
    values = schema.get("enum")
    if isinstance(values, list):
        choices = "、".join(f"`{json.dumps(value, ensure_ascii=False, separators=(',', ':'))}`" for value in values)
        return f"枚举（{choices}）"
    return field.get("type") or schema.get("type") or "任意类型"


def verify_export(markdown, catalog, profile):
    tools = catalog.get("tools", [])
    check(len(tools) == 1, "the live catalog contains exactly the fixture tool")
    tool = tools[0]
    check(tool["serverId"] == profile["id"], "the live tool belongs to the saved fixture profile")
    check(f"## `{markdown_inline(tool['name'])}`" in markdown, "the exported catalog includes the live tool name")
    check(f"服务器：`{markdown_inline(tool['server'])}`" in markdown, "the exported catalog includes the discovered server name")
    check(markdown_inline(tool["description"]) in markdown, "the exported catalog includes the live tool description")

    fields = tool.get("inputFields", [])
    parameter_lines = [line for line in markdown.splitlines() if line.startswith("- `")]
    check(len(parameter_lines) == len(fields), "the export contains exactly the discovered input fields")
    for field in fields:
        schema = field.get("schema") or {}
        required = "必填" if field.get("required") else "选填"
        description = markdown_inline(schema.get("description") or field.get("description")) or "暂无说明。"
        expected_line = (
            f"- `{markdown_inline(field['name'])}`（{field_type(field)}，{required}）— {description}"
        )
        check(expected_line in parameter_lines, f"the exported parameter matches live schema: {field['name']}")


def run_smoke(work_directory, base_url):
    node = shutil.which("node")
    browser_errors = []
    server_errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        try:
            context = browser.new_context(accept_downloads=True)
            page = context.new_page()
            page.on("pageerror", lambda error: browser_errors.append(str(error)))
            page.on("console", lambda message: browser_errors.append(message.text) if message.type == "error" else None)
            page.on(
                "response",
                lambda response: server_errors.append(f"HTTP {response.status} {response.url}")
                if response.status >= 500 else None,
            )
            page.goto(base_url, wait_until="domcontentloaded")

            page.locator("#profile-name").fill("Catalog export smoke")
            page.locator("#profile-command").fill(node)
            page.locator("#profile-args").fill(str(EXAMPLE_SERVER))
            page.locator("#profile-cwd").fill(str(PROJECT_ROOT))
            page.locator("#save-profile").click()
            page.wait_for_function(
                "() => document.querySelector('#connection-hint')?.textContent?.includes('已将')",
                timeout=15_000,
            )

            profiles_payload = get_json(base_url, "/api/playground/profiles")
            profile = next(
                (entry for entry in profiles_payload["profiles"] if entry["name"] == "Catalog export smoke"),
                None,
            )
            check(profile is not None, "the example MCP server profile was saved")

            page.locator("#tool-catalog-tab").click()
            page.locator("#tool-catalog-view").wait_for(state="visible")
            page.wait_for_function(
                "profileId => Array.from(document.querySelector('#tool-catalog-profile').options)"
                ".some(option => option.value === profileId)",
                arg=profile["id"],
                timeout=15_000,
            )
            page.locator("#tool-catalog-profile").select_option(profile["id"])
            page.locator("#tool-catalog-connect-button").click()
            page.wait_for_function(
                "() => document.querySelector('#tool-catalog-count')?.textContent === '1'",
                timeout=30_000,
            )

            catalog = get_json(base_url, "/api/tool-catalog")
            tools = catalog.get("tools", [])
            check(len(tools) == 1, "the live catalog contains exactly the fixture tool")
            check(tools[0]["name"] == "greet", "the live catalog exposes the greet fixture tool")

            with page.expect_download(timeout=30_000) as download_info:
                page.locator("#tool-catalog-export").click()
            download = download_info.value
            check(download.suggested_filename == DOWNLOAD_NAME, "the browser download has the expected Markdown filename")
            download_path = work_directory / DOWNLOAD_NAME
            download.save_as(str(download_path))
            markdown = download_path.read_text(encoding="utf-8")
            verify_export(markdown, catalog, profile)
            check(not browser_errors, "the browser emitted no uncaught page errors: " + "; ".join(browser_errors))
            check(not server_errors, "the browser received no HTTP 5xx responses: " + "; ".join(server_errors))
        finally:
            browser.close()


def main():
    temporary_root = Path(os.environ.get("TMPDIR") or tempfile.gettempdir())
    temporary_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="tool-catalog-export-smoke-", dir=temporary_root) as temporary_path:
        work_directory = Path(temporary_path)
        port = available_port()
        base_url = f"http://127.0.0.1:{port}"
        process, output = start_server(work_directory, port)
        try:
            wait_for_server(process, output, base_url)
            run_smoke(work_directory, base_url)
        finally:
            stop_server(process)
        print("Tool catalog export browser smoke passed: started the local app, connected the example MCP server, and verified the real Markdown download against the live catalog.")


if __name__ == "__main__":
    main()
