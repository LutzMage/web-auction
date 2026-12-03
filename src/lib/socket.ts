import { io, type Socket } from "socket.io-client";
import type { ClientToServerEvents, ServerToClientEvents } from "./events";

// One connection for the whole app. Components call socket.connect() in an effect, so nothing connects during server rendering.
export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io({ autoConnect: false });
