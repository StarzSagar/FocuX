"""Flask application factory and API routes."""

from flask import Flask, jsonify

from backend.config import Config, PROJECT_ROOT
from backend.database.connection import initialize_database


def create_app(config_object=Config):
    """Create and configure the Focux web application."""
    app = Flask(
        __name__,
        static_folder=str(PROJECT_ROOT / "frontend"),
        static_url_path="",
    )
    app.config.from_object(config_object)
    initialize_database(app.config["DATABASE_PATH"])

    @app.get("/api/health")
    def health():
        """Report that the HTTP server is available."""
        return jsonify(status="ok", message="Focux server is running")

    return app