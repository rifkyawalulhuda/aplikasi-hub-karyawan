import { useEffect, useState } from 'react';

function getRemainingSeconds(until) {
	if (!until) return 0;
	return Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

/**
 * Returns remaining whole seconds until a timestamp (ms). Keeps ticking while
 * `until` is in the future and returns 0 once reached.
 */
function useCountdownUntil(until) {
	const [remaining, setRemaining] = useState(() => getRemainingSeconds(until));

	useEffect(() => {
		setRemaining(getRemainingSeconds(until));
		if (!until) return undefined;

		const timer = setInterval(() => {
			const next = getRemainingSeconds(until);
			setRemaining(next);
			if (next <= 0) {
				clearInterval(timer);
			}
		}, 1000);

		return () => clearInterval(timer);
	}, [until]);

	return remaining;
}

export default useCountdownUntil;
