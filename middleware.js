import { next } from '@vercel/functions/middleware';

export const config = {
  matcher: ['/((?!api/|admin/|_vercel/|js/|css/|images/|lib/).*)']
};

export default function middleware(request) {
  const url = new URL(request.url);
  if (!['my-blog-sable-omega.vercel.app', 'www.aoiblog.top'].includes(url.hostname) ||
      !['GET', 'HEAD'].includes(request.method) ||
      /^\/(?:admin|api|_vercel|\.well-known)(?:\/|$)/i.test(url.pathname) ||
      !/(?:\/|\.html?|\/[^/.]+)$/i.test(url.pathname)) {
    return next();
  }
  const target = new URL('https://aoiblog.top');
  target.pathname = url.pathname;
  target.search = url.search;
  return Response.redirect(target, 307);
}
