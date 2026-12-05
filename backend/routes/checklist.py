"""HTTP routes for local daily checklist tasks."""

from flask import Blueprint, current_app, jsonify, request

from backend.services import checklist_service

checklist_blueprint = Blueprint("checklist", __name__, url_prefix="/api/checklist")


def _database_path():
    return current_app.config["DATABASE_PATH"]


def _body():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise checklist_service.ChecklistError("request body must be a JSON object")
    return body


def _handle_error(error):
    return jsonify(success=False, error=str(error)), error.status_code


@checklist_blueprint.errorhandler(checklist_service.ChecklistError)
def handle_checklist_error(error):
    return _handle_error(error)


@checklist_blueprint.get("")
def get_tasks():
    try:
        tasks = checklist_service.list_tasks(_database_path(), request.args.get("date"))
        return jsonify(success=True, date=request.args.get("date"), tasks=tasks)
    except checklist_service.ChecklistError as error:
        return _handle_error(error)


@checklist_blueprint.post("")
def create_task():
    try:
        body = _body()
        task = checklist_service.create_task(_database_path(), body.get("date"), body.get("title"))
        return jsonify(success=True, task=task), 201
    except checklist_service.ChecklistError as error:
        return _handle_error(error)


@checklist_blueprint.patch("/<int:task_id>")
def update_task(task_id):
    try:
        task = checklist_service.update_task(_database_path(), task_id, _body())
        return jsonify(success=True, task=task)
    except checklist_service.ChecklistError as error:
        return _handle_error(error)


@checklist_blueprint.delete("/<int:task_id>")
def delete_task(task_id):
    try:
        checklist_service.delete_task(_database_path(), task_id)
        return jsonify(success=True, deleted_id=task_id)
    except checklist_service.ChecklistError as error:
        return _handle_error(error)


@checklist_blueprint.patch("/reorder")
def reorder_tasks():
    try:
        body = _body()
        tasks = checklist_service.reorder_tasks(
            _database_path(), body.get("date"), body.get("task_ids")
        )
        return jsonify(success=True, tasks=tasks)
    except checklist_service.ChecklistError as error:
        return _handle_error(error)