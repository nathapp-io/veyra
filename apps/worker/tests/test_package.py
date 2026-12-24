from importlib import import_module
from importlib.metadata import distribution


def test_worker_distribution() -> None:
    name = distribution("veyra-worker").metadata["Name"]
    assert import_module(name.replace("-", "_")).__name__ == "veyra_worker"
