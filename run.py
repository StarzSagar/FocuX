"""Development entry point for the Focux Flask server."""

from backend.app import create_app
from backend.config import Config

app = create_app()


if __name__ == "__main__":
    # Debug mode is off by default; enable only in an explicitly local environment.
    app.run(host=Config.HOST, port=Config.PORT, debug=Config.DEBUG)