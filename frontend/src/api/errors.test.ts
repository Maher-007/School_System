import { describe, expect, it } from 'vitest';
import { ApiError } from './errors';

describe('ApiError.fromResponse', () => {
  it('keeps the code, the sentence, the field errors and the reference', () => {
    const response = new Response(null, { status: 400 });
    const error = ApiError.fromResponse(response, {
      status: 400,
      code: 'VALIDATION_FAILED',
      title: 'Some details need fixing',
      detail: 'Some of the details provided need fixing.',
      requestId: 'req-123',
      errors: [{ field: 'endTime', message: 'The lesson must end after it starts.' }],
    });

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toBe('Some of the details provided need fixing.');
    expect(error.requestId).toBe('req-123');
    expect(error.fieldError('endTime')).toBe('The lesson must end after it starts.');
    expect(error.fieldError('startTime')).toBeUndefined();
  });

  it('falls back to the header for the reference', () => {
    const response = new Response(null, { status: 500, headers: { 'x-request-id': 'from-header' } });
    const error = ApiError.fromResponse(response, { code: 'INTERNAL_ERROR', detail: 'Something went wrong.' });

    expect(error.requestId).toBe('from-header');
  });

  it('says something sensible when the body is not a problem at all', () => {
    const error = ApiError.fromResponse(new Response(null, { status: 502 }), '<html>Bad gateway</html>');

    expect(error.status).toBe(502);
    expect(error.message).toBe('Something went wrong on our side. Please try again.');
    expect(error.fieldErrors).toEqual([]);
  });
});
