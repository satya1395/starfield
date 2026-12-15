"""A stand-in for subprocess.Popen in tests that only need a command's output and exit code."""
from __future__ import annotations


class FakePopen:
    def __init__(self, args, output: str, code: int) -> None:  # noqa: ANN001
        self.args = args
        self.returncode: int | None = None
        self._output = output
        self._code = code

    def communicate(self) -> tuple[str, None]:
        self.returncode = self._code
        return self._output, None

    def poll(self) -> int | None:
        return self.returncode

    def wait(self, timeout: float | None = None) -> int:
        self.returncode = self._code
        return self._code

    def send_signal(self, sig: int) -> None:
        self.returncode = self._code

    def kill(self) -> None:
        self.returncode = self._code
