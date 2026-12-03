import { io } from "socket.io-client";

// One connection for the whole app. Components call socket.connect() in an effect, so nothing connects during server rendering.
export const socket = io({ autoConnect: false });
