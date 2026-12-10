export const sessionStatusOrder = Object.freeze([
  "created",
  "participant_a_capturing",
  "waiting_for_participant_b",
  "participant_b_capturing",
  "completed",
]);

export function getProgressTarget(participant, submittedCount, frameCount) {
  if (participant === "A") {
    return submittedCount === frameCount
      ? "waiting_for_participant_b"
      : "participant_a_capturing";
  }
  if (participant === "B") {
    return submittedCount === frameCount ? "completed" : "participant_b_capturing";
  }
  throw new Error("Unknown participant.");
}

export function isParticipantAComplete(submittedCount, frameCount) {
  return submittedCount === frameCount;
}

export function getSessionProgressTarget(participantACount, participantBCount, frameCount) {
  if (!isParticipantAComplete(participantACount, frameCount)) {
    return "participant_a_capturing";
  }
  if (participantBCount === frameCount) return "completed";
  if (participantBCount > 0) return "participant_b_capturing";
  return "waiting_for_participant_b";
}

export async function advanceMonotonicStatus(targetStatus, readStatus, compareAndSet) {
  const targetIndex = sessionStatusOrder.indexOf(targetStatus);
  if (targetIndex < 0) throw new Error("Unknown target session status.");

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const currentStatus = await readStatus();
    const currentIndex = sessionStatusOrder.indexOf(currentStatus);
    if (currentIndex < 0) throw new Error("Unknown current session status.");
    if (currentIndex >= targetIndex) return currentStatus;

    const nextStatus = sessionStatusOrder[currentIndex + 1];
    await compareAndSet(currentStatus, nextStatus);
  }

  throw new Error("Session status kept changing; retry the progress update.");
}
