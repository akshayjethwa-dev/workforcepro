declare module 'express' {
  import type { IncomingMessage, ServerResponse } from 'node:http';

  export interface Request extends IncomingMessage {
    body?: any;
    path: string;
    params: Record<string, string>;
    query: Record<string, any>;
    headers: IncomingMessage['headers'];
    method: string;
    url: string;
  }

  export interface Response extends ServerResponse {
    status(code: number): this;
    json(body?: any): this;
    send(body?: any): this;
    sendFile(path: string, callback?: (err?: Error) => void): void;
    setHeader(name: string, value: number | string | readonly string[]): this;
  }

  export type NextFunction = (err?: any) => void;

  export type RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => any;

  export interface Express {
    disable(setting: string): this;
    use(...handlers: Array<string | RequestHandler | ((req: any, res: any, next: any) => any)>): this;
    get(path: string, ...handlers: RequestHandler[]): this;
    post(path: string, ...handlers: RequestHandler[]): this;
    put(path: string, ...handlers: RequestHandler[]): this;
    delete(path: string, ...handlers: RequestHandler[]): this;
    listen(port: number, hostname: string, callback?: () => void): any;
    listen(port: number, callback?: () => void): any;
  }

  function express(): Express;

  namespace express {
    function json(options?: { limit?: string | number }): RequestHandler;
    function urlencoded(options?: { extended?: boolean; limit?: string | number }): RequestHandler;
    function static(root: string, options?: { index?: boolean | string | string[] }): RequestHandler;
  }

  export default express;
}
