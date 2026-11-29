"""``swn`` command: run the server on 0.0.0.0:8080 (``SWN_PORT`` to change the port)."""

import logging
import os
import sys

import uvicorn

from swn.app import create_app
from swn.config import ConfigError, load_config
from swn.topology import TopologyError


def main() -> None:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    # httpx logs every request at INFO: several lines per poll and cluster.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    try:
        app = create_app(load_config())
    except (ConfigError, TopologyError) as err:
        sys.exit(f"swn: configuration error: {err}")
    port = int(os.environ.get("SWN_PORT", "8080"))
    # One access-log line per browser poll adds up; the ingress logs requests anyway.
    access_log = os.environ.get("SWN_ACCESS_LOG") == "1"
    uvicorn.run(app, host="0.0.0.0", port=port, access_log=access_log)


if __name__ == "__main__":
    main()
