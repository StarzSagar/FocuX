"""Flask application factory and API routes."""

from flask import Flask, jsonify

from backend.config import Config, PROJECT_ROOT
from backend.database.connection import initialize_database
from backend.routes.checklist import checklist_blueprint
from backend.routes.statistics import statistics_blueprint
from backend.routes.timer import timer_blueprint


def create_app(config_object=Config):
    """Create and configure the Focux web application."""
    app = Flask(
        __name__,
        static_folder=str(PROJECT_ROOT / "frontend"),
        static_url_path="",
    )
    app.config.from_object(config_object)
    initialize_database(app.config["DATABASE_PATH"])
    app.register_blueprint(timer_blueprint)
    app.register_blueprint(checklist_blueprint)
    app.register_blueprint(statistics_blueprint)

    @app.get("/")
    def dashboard():
        """Serve the single-page dashboard from the frontend asset folder."""
        return app.send_static_file("index.html")

    @app.get("/api/health")
    def health():
        """Report that the HTTP server is available."""
        return jsonify(status="ok", message="Focux server is running")

    @app.get("/api/client-config")
    def client_config():
        """Expose non-sensitive client flags needed for development-only UI."""
        return jsonify(success=True, development=bool(app.debug))

    return app