import type * as Electron from "electron";

type Request = Electron.DisplayMediaRequestHandlerHandlerRequest;
interface Routes {
  // undefined means there is no armed recording. A rejected request returns
  // an empty response and must not fall through to a different source.
  recording?: (request: Request) => Electron.Streams | undefined;
  chooseWindow?: (request: Request) => Promise<Electron.Streams>;
  choosing?: boolean;
}

const routes = new WeakMap<Electron.Session, Routes>();

// Electron exposes one display-media handler per session. A tab recording
// and the explicit window picker must never replace one another's handler.
export function displayMediaRoutes(session: Electron.Session): Routes {
  const installed = routes.get(session);
  if (installed) return installed;
  const route: Routes = {};
  session.setDisplayMediaRequestHandler((request, respond) => {
    const recording = route.recording?.(request);
    if (recording !== undefined) {
      respond(recording);
      return;
    }
    if (
      !route.chooseWindow ||
      route.choosing ||
      !request.userGesture ||
      !request.videoRequested ||
      request.audioRequested ||
      !request.frame
    ) {
      respond({});
      return;
    }
    route.choosing = true;
    const complete = (stream: Electron.Streams) => {
      route.choosing = false;
      respond(stream);
    };
    void route.chooseWindow(request).then(complete, () => complete({}));
  });
  routes.set(session, route);
  return route;
}
