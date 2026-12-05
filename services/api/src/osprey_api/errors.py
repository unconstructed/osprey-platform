"""API errors: HTTP 4xx with {"error": {"code", "message"}}. Messages are shown to the customer as is."""


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message

    def body(self) -> dict[str, dict[str, str]]:
        return {"error": {"code": self.code, "message": self.message}}


def bad_request(code: str, message: str) -> ApiError:
    return ApiError(400, code, message)


def not_found(message: str = "We couldn't find that.") -> ApiError:
    return ApiError(404, "not_found", message)
