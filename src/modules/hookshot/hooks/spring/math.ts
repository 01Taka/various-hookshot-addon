import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { MotionOutput, MotionSnapshot } from "../../../../lib/addon-utils";
import {
  AIR_DRAG_BASE,
  EPSILON,
  PROJECTION_FALLBACK_DISTANCE,
} from "../../constants";
import { getNormalComponent } from "../../math/physics-utils";
import { SpringRopeParams } from "./type";

/**
 * 完全な双方向バネ（フックの法則）と曲げ復元力の要求を MotionSystem へ出力します。
 */
export function contributeSpringMotion(
  anchor: Vector3,
  {
    naturalLength,
    maxLength,
    baumgarteFactor,
    stiffness,
    damping,
    maxAcceleration,
    minRadialDenominator,
    minBendingDenominator,
    surfaceNormal,
    bendingAxis,
    bendingStiffness,
    bendingPower,
    bendingDamping,
    bendingReturnDampingMultiplier = 4.0,
    horizontalBendingMaxAccel,
    surfacePenetrationMultiplier,
  }: SpringRopeParams,
  snapshot: MotionSnapshot,
  out: MotionOutput,
): void {
  const diff = Vector3Utils.subtract(snapshot.position, anchor);
  const r = Vector3Utils.magnitude(diff);
  const referenceAxis = bendingAxis ?? surfaceNormal;
  const normal =
    r >= PROJECTION_FALLBACK_DISTANCE
      ? Vector3Utils.scale(diff, 1 / r)
      : (referenceAxis ?? { x: 0, y: 1, z: 0 });

  const vWork = snapshot.velocity;
  let accelSum: Vector3 = { x: 0, y: 0, z: 0 };

  out.drag(
    {
      value: "vanilla",
      situation: {
        air: {
          value: { y: 0.98, xz: AIR_DRAG_BASE },
          method: "max",
          worldAxis: true,
        },
      },
    },
    "active",
  );

  const radialDenominator = Math.max(naturalLength, minRadialDenominator);
  const bendingDenominator = Math.max(naturalLength, minBendingDenominator);
  const effectiveStiffness = stiffness / radialDenominator;

  const stretch = r - naturalLength;
  const clampedStretchAccel = Math.min(
    effectiveStiffness * Math.abs(stretch),
    maxAcceleration,
  );
  const springAccel = Math.sign(stretch) * clampedStretchAccel;

  const vn = getNormalComponent(vWork, normal);
  const dampingAccel = vn * damping;
  const totalRadialAccel = springAccel + dampingAccel;

  accelSum = Vector3Utils.subtract(
    accelSum,
    Vector3Utils.scale(normal, totalRadialAccel),
  );

  if (referenceAxis && bendingStiffness > 0) {
    const cosTheta = Math.min(
      Math.max(Vector3Utils.dot(normal, referenceAxis), -1),
      1,
    );
    const theta = Math.acos(cosTheta);

    if (theta > EPSILON) {
      const tanVec = Vector3Utils.subtract(
        referenceAxis,
        Vector3Utils.scale(normal, cosTheta),
      );
      const tanLen = Vector3Utils.magnitude(tanVec);

      let restoreTangent: Vector3;
      if (tanLen > EPSILON) {
        restoreTangent = Vector3Utils.scale(tanVec, 1 / tanLen);
      } else {
        const vPerp = Vector3Utils.subtract(
          vWork,
          Vector3Utils.scale(normal, Vector3Utils.dot(vWork, normal)),
        );
        const vPerpLen = Vector3Utils.magnitude(vPerp);
        if (vPerpLen > EPSILON) {
          restoreTangent = Vector3Utils.scale(vPerp, 1 / vPerpLen);
        } else {
          const fallbackRef =
            Math.abs(normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
          restoreTangent = Vector3Utils.normalize(
            Vector3Utils.cross(normal, fallbackRef),
          );
        }
      }

      const bendingStrain = (r * theta) / bendingDenominator;
      let effectiveBendingCap = maxAcceleration;
      if (horizontalBendingMaxAccel !== undefined) {
        const horizontalFactor = cosTheta >= 0 ? Math.sin(theta) : 1.0;
        const uprightWeight = Math.pow(1 - horizontalFactor, 2);
        effectiveBendingCap =
          horizontalBendingMaxAccel +
          (maxAcceleration - horizontalBendingMaxAccel) * uprightWeight;
      }
      const clampedBendingAccel = Math.min(
        bendingStiffness * Math.pow(bendingStrain, bendingPower),
        effectiveBendingCap,
      );
      const tangentVel = Vector3Utils.dot(vWork, restoreTangent);
      const effectiveBendingDamping = Math.min(
        bendingDamping * (tangentVel > 0 ? bendingReturnDampingMultiplier : 1.0),
        0.95,
      );
      const totalTangentAccel =
        clampedBendingAccel - tangentVel * effectiveBendingDamping;

      accelSum = Vector3Utils.add(
        accelSum,
        Vector3Utils.scale(restoreTangent, totalTangentAccel),
      );
    }

    const rVec = Vector3Utils.subtract(snapshot.position, anchor);
    const s = Vector3Utils.dot(rVec, referenceAxis);
    const pushNormal =
      surfaceNormal ?? (s < 0 ? referenceAxis : undefined);
    if (pushNormal) {
      const pushDot = Vector3Utils.dot(rVec, pushNormal);
      if (pushDot < 0) {
        const penetrationPush = Math.min(
          Math.abs(pushDot) * (effectiveStiffness * surfacePenetrationMultiplier),
          maxAcceleration,
        );
        accelSum = Vector3Utils.add(
          accelSum,
          Vector3Utils.scale(pushNormal, penetrationPush),
        );
      }
    }
  }

  if (accelSum.x !== 0 || accelSum.y !== 0 || accelSum.z !== 0) {
    out.addAcceleration(accelSum);
  }

  if (maxLength) {
    out.constraint({
      shape: { kind: "sphereInside", center: anchor, radius: maxLength },
      strength: baumgarteFactor,
    });
  }
}
