export class ApiResponse {
  constructor(statusCode, data = null, message = 'Operation successful', meta = null) {
    this.status = statusCode < 400 ? 'success' : 'fail';
    this.statusCode = statusCode;
    this.message = message;
    if (data !== null) {
      this.data = data;
    }
    if (meta !== null) {
      this.meta = meta;
    }
  }

  static success(
    res,
    data = null,
    message = 'Operation successful',
    statusCode = 200,
    meta = null
  ) {
    const response = new ApiResponse(statusCode, data, message, meta);
    return res.status(statusCode).json(response);
  }

  static created(res, data = null, message = 'Resource created successfully') {
    return ApiResponse.success(res, data, message, 201);
  }
}
