// Ambient fallback declarations for express so editors/IDEs resolve types cleanly
// even before local node_modules re-indexing. When node_modules/@types/express is present,
// TypeScript resolves the installed package definitions first.
declare module 'express' {
  export interface Request {
    body?: any;
    path: string;
    params: Record<string, string>;
    query: Record<string, any>;
    headers: Record<string, string | string[] | undefined>;
    method: string;
    url: string;
    originalUrl?: string;
    baseUrl?: string;
  }

  export interface Response {
    status(code: number): this;
    json(body?: any): this;
    send(body?: any): this;
    sendFile(path: string, callback?: (err?: Error) => void): void;
    setHeader(name: string, value: number | string | readonly string[]): this;
    set?(field: string, value?: string | string[]): this;
  }

  export type NextFunction = (err?: any) => void;

  export type RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => any;

  export type ErrorRequestHandler = (
    err: any,
    req: Request,
    res: Response,
    next: NextFunction
  ) => any;

  export interface Router extends RequestHandler {
    use(
      ...handlers: Array<
        | string
        | RequestHandler
        | ErrorRequestHandler
        | Router
        | ((req: any, res: any, next: any) => any)
      >
    ): this;
    get(path: string, ...handlers: RequestHandler[]): this;
    post(path: string, ...handlers: RequestHandler[]): this;
    put(path: string, ...handlers: RequestHandler[]): this;
    patch(path: string, ...handlers: RequestHandler[]): this;
    delete(path: string, ...handlers: RequestHandler[]): this;
    all(path: string, ...handlers: RequestHandler[]): this;
  }

  export interface Express extends Router {
    disable(setting: string): this;
    listen(port: number, hostname: string, callback?: () => void): any;
    listen(port: number, callback?: () => void): any;
  }

  function express(): Express;

  namespace express {
    function Router(options?: Record<string, unknown>): Router;
    function json(options?: { limit?: string | number }): RequestHandler;
    function urlencoded(options?: { extended?: boolean; limit?: string | number }): RequestHandler;
    function static(root: string, options?: { index?: boolean | string | string[] }): RequestHandler;
  }

  export default express;
}
