"""HTTPS transport for hosts where Node cannot connect to Google."""
import json
import sys
import urllib.error
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def main():
    data = json.load(sys.stdin.buffer)
    request = urllib.request.Request(
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        data=data["body"].encode("utf-8"),
        headers={"Authorization": "Bearer " + data["key"], "Content-Type": "application/json"},
    )
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=8) as response:
        sys.stdout.buffer.write(response.read(65536))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError):
        sys.exit(1)
