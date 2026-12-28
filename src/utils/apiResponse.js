export const sendSuccess = (
  res,
  { statusCode = 200, message = "OK", data = {}, meta = {} } = {},
) => {
  return res.status(statusCode).json({
    success: true,
    data,
    message,
    meta,
  });
};

export const sendError = (
  res,
  {
    statusCode = 500,
    code = "INTERNAL_SERVER_ERROR",
    message = "Something went wrong",
    fields,
  } = {},
) => {
  const error = { code, message };

  if (fields) {
    error.fields = fields;
  }

  return res.status(statusCode).json({
    success: false,
    error,
  });
};

class ApiResponse {
  constructor({
    statusCode = 200,
    success,
    code = null,
    message,
    data = null,
    fields = null,
  }) {
    this.statusCode = statusCode;
    this.success = success;
    this.code = code;
    this.message = message;
    this.data = data;
    this.fields = fields;
  }

  send(res) {
    const response = {
      success: this.success,
      message: this.message,
    };

    if (this.code) {
      response.code = this.code;
    }

    if (this.success) {
      response.data = this.data;
    }

    if (this.fields) {
      response.fields = this.fields;
    }

    return res.status(this.statusCode).json(response);
  }
}

export class SuccessResponse extends ApiResponse {
  constructor({
    statusCode = 200,
    code = null,
    message = "Request completed successfully.",
    data = null,
  } = {}) {
    super({
      statusCode,
      success: true,
      code,
      message,
      data,
    });
  }
}

export class ErrorResponse extends ApiResponse {
  constructor({
    statusCode = 500,
    code = "INTERNAL_SERVER_ERROR",
    message = "Something went wrong.",
    fields = null,
  } = {}) {
    super({
      statusCode,
      success: false,
      code,
      message,
      fields,
    });
  }
}
