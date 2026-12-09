import type { CallCandidate, CallSignalIn, CallSignalOut } from "@/lib/events";

// STUN lets two browsers find their public addresses. A TURN relay for networks that block direct connections comes later.
const ICE_SERVERS: RTCIceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];

export type Kind = "camera" | "mic";

// The 640x360 at up to 24 frames per second keeps five copies of the video within a home upload speed.
// Echo cancellation and noise suppression stay on, as browsers default.
const CONSTRAINTS: Record<Kind, MediaStreamConstraints> = {
  camera: { video: { width: 640, height: 360, frameRate: { max: 24 } } },
  mic: { audio: true },
};
export const openDevice = async (kind: Kind) => (await navigator.mediaDevices.getUserMedia(CONSTRAINTS[kind])).getTracks()[0];

type Peer = {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  // The polite side has none until the first offer arrives: it takes the offer's transceivers (see adopt).
  senders: Partial<Record<Kind, RTCRtpSender>>;
  // Signals are handled one at a time: a candidate must wait for the description before it.
  queue: Promise<void>;
  // Starting over and telling the page it has trouble: see watch().
  retry?: ReturnType<typeof setTimeout>;
  stall?: ReturnType<typeof setTimeout>;
  attempts: number;
};

// Not connected this long (or failed): the tile says it can't connect.
const STALL_MS = 8000;

type Events = {
  // Our side of a signal, for the socket.
  send: (signal: CallSignalOut) => void;
  // A remote track arrived. Its stream holds just that track.
  onTrack: (peerId: string, kind: "audio" | "video", stream: MediaStream) => void;
  // The connection has failed or stalled (true), or is connected again (false).
  onTrouble: (peerId: string, trouble: boolean) => void;
};

// One RTCPeerConnection per other call tab, with MDN's "perfect negotiation": either side may start an offer, and when
// both do at once, the polite side (the larger call id) steps back. Plain code, apart from React and the socket.
export class CallMesh {
  private peers = new Map<string, Peer>();
  // Signals from a tab this page has not opened yet (the member list can trail the sender). open() replays them.
  private early = new Map<string, CallSignalIn[]>();
  private tracks: Record<Kind, MediaStreamTrack | null> = { camera: null, mic: null };

  constructor(
    private myId: string,
    private events: Events,
  ) {}

  ids() {
    return [...this.peers.keys()];
  }

  open(id: string) {
    if (this.peers.has(id)) return;
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const polite = this.myId > id;
    // Both kinds are negotiated up front, so turning a device on or off later is only a replaceTrack on a sender:
    // no new offer, and null releases the device. Only the impolite side creates them: the polite side takes the
    // ones in the offer. Its own addTransceiver ones would never match the offer's m-lines (Chromium opens new ones),
    // so its media would wait for a second offer, and that offer could be lost or ignored.
    const senders: Peer["senders"] = {};
    if (!polite) {
      senders.mic = pc.addTransceiver("audio", { direction: "sendrecv" }).sender;
      senders.camera = pc.addTransceiver("video", { direction: "sendrecv" }).sender;
    }
    const peer: Peer = {
      pc,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      senders,
      queue: Promise.resolve(),
      attempts: 0,
    };
    this.peers.set(id, peer);
    // New peers get the tracks that are on now.
    for (const kind of ["mic", "camera"] as const) if (this.tracks[kind]) void peer.senders[kind]?.replaceTrack(this.tracks[kind]);

    pc.onnegotiationneeded = async () => {
      // Only the impolite side makes the first offer. If both did, the polite side would roll its offer back, and
      // Chromium then never gathers candidates for that connection: it stayed unconnected about one pair in three
      // with six players.
      if (peer.polite && !pc.remoteDescription) return;
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        this.events.send({ to: id, description: pc.localDescription!.toJSON() });
      } catch {
        // The connection closed while negotiating.
      } finally {
        peer.makingOffer = false;
      }
    };
    // Skip the null that ends the list: the server's contract carries real candidates only.
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.events.send({ to: id, candidate: candidate.toJSON() as CallCandidate });
    };
    pc.ontrack = ({ track }) => this.events.onTrack(id, track.kind as "audio" | "video", new MediaStream([track]));

    pc.onconnectionstatechange = () => this.watch(id, peer);
    this.watch(id, peer);

    for (const msg of this.early.get(id) ?? []) this.signal(msg);
    this.early.delete(id);
  }

  // Keeps trying until the connection is up or the member leaves. The server drops a signal when the other tab has no
  // live socket at that moment (a reconnect, or React's dev double mount), and nothing resends it, so a connection can
  // stay "new" for good; one can also fail or stall on a hard network. Either way the impolite side starts over: it rolls
  // back its offer and asks for a fresh one, with fresh candidates. Waits grow (3 s when nothing has moved yet, else 8 s,
  // doubling up to 30 s) so a slow connection isn't restarted over and over. Only one side restarts, so they never collide.
  private watch(id: string, peer: Peer) {
    const { pc } = peer;
    const state = pc.connectionState;
    if (state === "closed") return;
    if (state === "connected") {
      clearTimeout(peer.stall);
      clearTimeout(peer.retry);
      peer.stall = peer.retry = undefined;
      peer.attempts = 0;
      this.events.onTrouble(id, false);
      return;
    }
    if (state === "failed") {
      clearTimeout(peer.stall);
      peer.stall = undefined;
      this.events.onTrouble(id, true);
    } else {
      peer.stall ??= setTimeout(() => this.events.onTrouble(id, true), STALL_MS);
    }
    if (peer.polite || peer.retry) return;
    const wait = Math.min((state === "new" ? 3000 : 8000) * 2 ** peer.attempts, 30_000);
    peer.retry = setTimeout(async () => {
      peer.retry = undefined;
      if (pc.connectionState === "connected" || pc.connectionState === "closed") return;
      peer.attempts++;
      try {
        if (pc.signalingState === "have-local-offer") await pc.setLocalDescription({ type: "rollback" });
        pc.restartIce();
      } catch {
        // The connection closed meanwhile.
      }
      this.watch(id, peer);
    }, wait);
  }

  close(id: string) {
    const peer = this.peers.get(id);
    clearTimeout(peer?.retry);
    clearTimeout(peer?.stall);
    this.peers.get(id)?.pc.close();
    this.peers.delete(id);
    this.early.delete(id);
  }

  closeAll() {
    for (const id of [...this.peers.keys()]) this.close(id);
  }

  // Turning a device on or off: the same sender, so no renegotiation. null stops sending (and the caller stops the track).
  setTrack(kind: Kind, track: MediaStreamTrack | null) {
    this.tracks[kind] = track;
    for (const peer of this.peers.values()) void peer.senders[kind]?.replaceTrack(track);
  }

  signal(msg: CallSignalIn) {
    const peer = this.peers.get(msg.from);
    if (!peer) {
      // Dropping the sender's offer would leave both sides waiting. Capped, so a tab that never shows up costs little.
      const held = this.early.get(msg.from) ?? [];
      if (held.length < 100) this.early.set(msg.from, [...held, msg]);
      return;
    }
    peer.queue = peer.queue.then(() => this.handle(peer, msg));
  }

  // The polite side sends over the transceivers the offer created, so one offer and answer carry both directions.
  private adopt(peer: Peer) {
    for (const t of peer.pc.getTransceivers()) {
      const kind: Kind = t.receiver.track.kind === "audio" ? "mic" : "camera";
      if (peer.senders[kind]) continue;
      t.direction = "sendrecv";
      peer.senders[kind] = t.sender;
      if (this.tracks[kind]) void t.sender.replaceTrack(this.tracks[kind]);
    }
  }

  private async handle(peer: Peer, msg: CallSignalIn) {
    const { pc } = peer;
    try {
      if ("description" in msg) {
        const { description } = msg;
        const collision = description.type === "offer" && (peer.makingOffer || pc.signalingState !== "stable");
        peer.ignoreOffer = !peer.polite && collision;
        if (peer.ignoreOffer) return;
        await pc.setRemoteDescription(description as RTCSessionDescriptionInit);
        if (description.type === "offer") {
          this.adopt(peer);
          await pc.setLocalDescription();
          this.events.send({ to: msg.from, description: pc.localDescription!.toJSON() });
        }
      } else {
        try {
          await pc.addIceCandidate(msg.candidate as RTCIceCandidateInit);
        } catch (e) {
          if (!peer.ignoreOffer) throw e;
        }
      }
    } catch {
      // A signal for a connection that has closed, or a malformed one: the connection simply doesn't progress.
    }
  }
}
