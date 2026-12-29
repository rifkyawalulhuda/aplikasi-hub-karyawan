import { useEffect } from 'react';
import { useSnackbar } from 'notistack';

import { consumeFlashMessage } from '@/utils/flashMessage';

function FlashMessageToast() {
	const { enqueueSnackbar } = useSnackbar();

	useEffect(() => {
		const flash = consumeFlashMessage();
		if (!flash) return;
		enqueueSnackbar(flash.message, { variant: flash.variant });
	}, [enqueueSnackbar]);

	return null;
}

export default FlashMessageToast;
