import { useId } from 'react';

export default function FormField({
    label,
    labelClassName = 'block text-sm font-medium text-gray-700 mb-1',
    id,
    ...inputProps
}) {
    const generatedId = useId();
    const inputId = id ?? generatedId;

    return (
        <div>
            <label htmlFor={inputId} className={labelClassName}>{label}</label>
            <input {...inputProps} id={inputId} />
        </div>
    );
}
